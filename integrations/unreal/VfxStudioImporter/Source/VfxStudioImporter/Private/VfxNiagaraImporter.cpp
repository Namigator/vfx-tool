// VfxNiagaraImporter: reads a VFX Studio Unreal export package (effect.json + Textures/*.png) and builds a
// NiagaraSystem. The module/input names used below are NOT guessed: they were confirmed on 2026-10-01 against the
// real UE 5.8 stock templates via FNiagaraStackGraphUtilities::GetStackFunctionInputs (an exported, non-legacy
// overload -- the module-name substring technique from the earlier spike (VfxNiagaraBuilder.cpp) is reused to find
// the UNiagaraNodeFunctionCall node, then GetOrCreateStackFunctionInputOverridePin sets a literal on it by exact
// parameter name). Confirmed names per template (see F:\Dev2\VFX-Tool\work\unreal-spike\logs\13_stdout.log for the
// raw dump this was read from):
//   Fountain:          SpawnRate.SpawnRate (float) | GravityForce.Gravity (Vector3f) | Drag.Drag (float)
//                      InitializeParticle.{Lifetime Min, Lifetime Max, Sprite Size Min, Sprite Size Max, Color}
//                      ShapeLocation.{Sphere Radius, Cone Angle, Box Size}  AddVelocity.{Velocity Speed, Cone Axis}
//   SimpleSpriteBurst: SpawnBurst_Instantaneous.{Spawn Count, Spawn Time} | InitializeParticle (same as above)
//   Minimal:           InitializeParticle only (NO spawn module -- see fromPlan.ts's template-selection comment)
#include "VfxNiagaraImporter.h"

#include "AssetToolsModule.h"
#include "IAssetTools.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "UObject/Package.h"
#include "UObject/SavePackage.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "HAL/PlatformFileManager.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

#include "NiagaraSystem.h"
#include "NiagaraSystemFactoryNew.h"
#include "NiagaraEmitter.h"
#include "NiagaraEmitterHandle.h"
#include "NiagaraScript.h"
#include "NiagaraScriptSource.h"
#include "NiagaraGraph.h"
#include "NiagaraNodeOutput.h"
#include "NiagaraNodeFunctionCall.h"
#include "NiagaraNodeInput.h"
#include "NiagaraDataInterface.h"
#include "NiagaraDataInterfaceCurve.h"
#include "NiagaraDataInterfaceColorCurve.h"
#include "NiagaraDataInterfaceVectorCurve.h"
#include "NiagaraNodeAssignment.h"
#include "EdGraphSchema_Niagara.h"
#include "Materials/MaterialExpressionTextureCoordinate.h"
#include "Materials/MaterialExpressionAbs.h"
#include "Materials/MaterialExpressionComponentMask.h"
#include "Materials/MaterialExpressionOneMinus.h"
#include "Materials/MaterialExpressionSmoothStep.h"
#include "Materials/MaterialExpressionConstantBiasScale.h"
#include "Materials/MaterialExpressionTextureSampleParameterSubUV.h"
#include "NiagaraSpriteRendererProperties.h"
#include "NiagaraConstants.h"
#include "NiagaraRibbonRendererProperties.h"
#include "NiagaraLightRendererProperties.h"
#include "NiagaraMeshRendererProperties.h"
#include "Engine/StaticMesh.h"
#include "StaticMeshCompiler.h"
#include "StaticMeshAttributes.h"
#include "MeshDescription.h"
#include "Materials/MaterialExpressionVertexColor.h"
#include "ViewModels/Stack/NiagaraStackGraphUtilities.h"
#include "ViewModels/Stack/NiagaraParameterHandle.h"

#include "Factories/TextureFactory.h"
#include "ObjectTools.h"
#include "Misc/App.h"
#include "Misc/PackageName.h"
#include "Engine/Texture2D.h"
#include "Materials/Material.h"
#include "Materials/MaterialInstanceConstant.h"
#include "Factories/MaterialInstanceConstantFactoryNew.h"
#include "Materials/MaterialExpressionTextureSampleParameter2D.h"
#include "Materials/MaterialExpressionParticleColor.h"
#include "Materials/MaterialExpressionMultiply.h"
#include "Materials/MaterialExpressionConstant.h"
#include "MaterialEditingLibrary.h"

DEFINE_LOG_CATEGORY_STATIC(LogVfxImporter, Log, All);

namespace
{
	bool SaveAssetObj(UObject* Asset)
	{
		if (!Asset) return false;
		UPackage* Package = Asset->GetOutermost();
		Package->MarkPackageDirty();
		Package->FullyLoad();
		const FString PackageFileName = FPackageName::LongPackageNameToFilename(Package->GetName(), FPackageName::GetAssetPackageExtension());
		FSavePackageArgs SaveArgs;
		SaveArgs.TopLevelFlags = RF_Public | RF_Standalone;
		SaveArgs.SaveFlags = SAVE_NoError;
		const bool bSaved = UPackage::SavePackage(Package, Asset, *PackageFileName, SaveArgs);
		UE_LOG(LogVfxImporter, Warning, TEXT("Save %s -> %s : %s"), *Asset->GetName(), *PackageFileName, bSaved ? TEXT("OK") : TEXT("FAILED"));
		return bSaved;
	}

	/** The static mesh asset to build into: a previous import's mesh, emptied, else a new one. The old package is loaded
	 *  first because SaveAssetObj's FullyLoad otherwise reads the old file over the mesh just built (a re-import kept the
	 *  old beams, 2026-12-23). */
	UStaticMesh* OpenStaticMesh(const FString& PackageName, const FString& AssetName)
	{
		UPackage* Package = CreatePackage(*PackageName);
		Package->FullyLoad();
		UStaticMesh* Mesh = FindObject<UStaticMesh>(Package, *AssetName);
		if (!Mesh) return NewObject<UStaticMesh>(Package, FName(*AssetName), RF_Public | RF_Standalone);
		Mesh->PreEditChange(nullptr);
		Mesh->SetNumSourceModels(0);
		Mesh->GetStaticMaterials().Empty();
		Mesh->GetSectionInfoMap().Clear();
		Mesh->GetOriginalSectionInfoMap().Clear();
		return Mesh;
	}

	FVector JsonVec3(const TArray<TSharedPtr<FJsonValue>>* Arr)
	{
		if (!Arr || Arr->Num() < 3) return FVector::ZeroVector;
		return FVector((*Arr)[0]->AsNumber(), (*Arr)[1]->AsNumber(), (*Arr)[2]->AsNumber());
	}

	/** Finds a module (function-call) node by FunctionName substring and overrides one named input literal. Mirrors
	 *  the technique proven in VfxNiagaraBuilder.cpp (GetOrderedModuleNodes/FindOutputNode are not exported in 5.8,
	 *  so this walks UEdGraph::Nodes directly). Logs whether the module was found so a missing module is never a
	 *  silent no-op. */
	bool OverrideLiteral(UNiagaraGraph* Graph, const TCHAR* ModuleNameSubstring, const TCHAR* InputName, const FNiagaraTypeDefinition& Type, const FString& LiteralValue)
	{
		if (!Graph) return false;
		for (UEdGraphNode* Node : Graph->Nodes)
		{
			UNiagaraNodeFunctionCall* ModuleNode = Cast<UNiagaraNodeFunctionCall>(Node);
			if (!ModuleNode || !ModuleNode->GetFunctionName().Contains(ModuleNameSubstring)) continue;
			// The override pin must be keyed by the ALIASED module input ("<ModuleName>.<Input>", built from
			// "Module.<Input>"); a bare "<Input>" name compiles to an orphan parameter ("Only one namespace entry found
			// for: LifetimeMin") and the system then refuses to activate.
			const FNiagaraParameterHandle ModuleHandle = FNiagaraParameterHandle::CreateModuleParameterHandle(FName(InputName));
			const FNiagaraParameterHandle Handle = FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(ModuleHandle, ModuleNode);
			UEdGraphPin& OverridePin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*ModuleNode, Handle, Type, FGuid(), FGuid());
			// A template input driven by a dynamic input (e.g. Fountain's random-range speed) ignores a literal: unlink it.
			if (OverridePin.LinkedTo.Num())
			{
				UE_LOG(LogVfxImporter, Display, TEXT("    %s.%s was driven by %s; replaced by a literal"), *ModuleNode->GetFunctionName(), InputName, *OverridePin.LinkedTo[0]->GetOwningNode()->GetNodeTitle(ENodeTitleType::ListView).ToString());
				OverridePin.BreakAllPinLinks();
			}
			OverridePin.DefaultValue = LiteralValue;
			UE_LOG(LogVfxImporter, Display, TEXT("    %s.%s = %s (pin %s)"), *ModuleNode->GetFunctionName(), InputName, *LiteralValue, *OverridePin.PinName.ToString());
			return true;
		}
		UE_LOG(LogVfxImporter, Warning, TEXT("    module containing '%s' not found (input '%s' not set)"), ModuleNameSubstring, InputName);
		return false;
	}
	/** Sets a module's static switch (a pin on the module node itself, e.g. Shape Location "Offset Mode", Initialize
	 *  Particle "UsePositionOffset"): these are not module inputs, and the stock templates ship some of them OFF, which is
	 *  why the Offset/Position Offset overrides above had no effect (Fountain: Offset Mode = None). Enum values are the
	 *  enum entry names ("NewEnumerator0"), booleans "true"/"false". */
	bool SetStaticSwitch(UNiagaraGraph* Graph, const TCHAR* ModuleNameSubstring, const TCHAR* PinName, const FString& Value)
	{
		if (!Graph) return false;
		for (UEdGraphNode* Node : Graph->Nodes)
		{
			UNiagaraNodeFunctionCall* Fn = Cast<UNiagaraNodeFunctionCall>(Node);
			if (!Fn || !Fn->GetFunctionName().Contains(ModuleNameSubstring)) continue;
			for (UEdGraphPin* Pin : Fn->Pins)
				if (Pin->Direction == EGPD_Input && Pin->PinName.ToString() == PinName)
				{
					Fn->Modify();
					Pin->DefaultValue = Value;
					UE_LOG(LogVfxImporter, Display, TEXT("    %s [switch %s] = %s"), *Fn->GetFunctionName(), PinName, *Value);
					return true;
				}
		}
		UE_LOG(LogVfxImporter, Warning, TEXT("    static switch %s.%s not found"), ModuleNameSubstring, PinName);
		return false;
	}

	/** UNiagaraNodeInput::GetDataInterface is not exported from NiagaraEditor; read the UPROPERTY through reflection. */
	UNiagaraDataInterface* NodeInputDataInterface(const UNiagaraNodeInput* In)
	{
		static FObjectProperty* Prop = FindFProperty<FObjectProperty>(UNiagaraNodeInput::StaticClass(), TEXT("DataInterface"));
		return Prop ? Cast<UNiagaraDataInterface>(Prop->GetObjectPropertyValue_InContainer(In)) : nullptr;
	}
	FString FloatLit(double V) { return FString::SanitizeFloat(V); }
	FString Vec3Lit(const FVector& V) { return FString::Printf(TEXT("%f,%f,%f"), V.X, V.Y, V.Z); }
	// Pin default-value syntax per Niagara type (NiagaraEditor/Private/TypeEditorUtilities): Vector3/4 are bare
	// "x,y,z"; Vector2 is "(X=..., Y=...)"; LinearColor is FLinearColor::ToString() "(R=...,G=...,B=...,A=...)".
	// A wrong syntax silently parses as zero (black particles, zero-size sprites).
	FString Vec2Lit(double A, double B) { return FString::Printf(TEXT("(X=%3.3f, Y=%3.3f)"), A, B); }
	FString ColorLit(const FLinearColor& C) { return C.ToString(); }

	/** Every override target for one emitter, applied to every usage graph reachable from the emitter (Spawn/Update
	 *  share one graph in this Niagara version, per the 2026-10-01 enumeration -- see file header). */
	struct FOverrideCtx { UNiagaraGraph* Graph = nullptr; };

	UNiagaraEmitter* LoadTemplate(const TCHAR* Path)
	{
		UNiagaraEmitter* E = LoadObject<UNiagaraEmitter>(nullptr, Path);
		if (!E) UE_LOG(LogVfxImporter, Error, TEXT("Failed to load emitter template: %s"), Path);
		return E;
	}

	/** Builds (once) the shared Additive/Translucent unlit sprite base materials under DestRoot/_Materials, or loads
	 *  them if already present from a previous import into the same project. */
	UMaterial* GetOrCreateBaseMaterial(const FString& DestRoot, bool bAdditive, int32 Columns = 1, int32 Rows = 1, bool bStaticCell = false)
	{
		// Flipbooks sample through a Particle SubUV node (the frame comes from the particle's SubImageIndex, the grid from
		// the sprite renderer's SubImage Size), so one SubUV base serves every grid.
		// Static-cell sheets (StaticSheetCell) sample one cell without blending into the next: their own base.
		const FString Grid = (Columns > 1 || Rows > 1) ? FString(bStaticCell ? TEXT("_SubUVCell") : TEXT("_SubUV")) : FString();
		// Match the working particle-trail material: apply the soft mask once in emissive, with opacity left at one.
		const FString Name = FString(bAdditive ? TEXT("M_VfxStudio_Additive_A4") : TEXT("M_VfxStudio_Translucent")) + Grid;
		const FString PackagePath = DestRoot / TEXT("_Materials");
		const FString AssetPath = PackagePath / Name;
		if (UMaterial* Existing = LoadObject<UMaterial>(nullptr, *(AssetPath + TEXT(".") + Name)))
		{
			return Existing;
		}
		IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
		UObject* NewAsset = AssetTools.CreateAsset(Name, PackagePath, UMaterial::StaticClass(), nullptr);
		UMaterial* Mat = Cast<UMaterial>(NewAsset);
		if (!Mat) { UE_LOG(LogVfxImporter, Error, TEXT("CreateAsset(Material %s) failed"), *Name); return nullptr; }

		Mat->SetShadingModel(MSM_Unlit);
		Mat->BlendMode = bAdditive ? BLEND_Additive : BLEND_Translucent;
		Mat->TwoSided = true;

		const bool bSubUV = Columns > 1 || Rows > 1;
		UMaterialExpression* TexExpr = UMaterialEditingLibrary::CreateMaterialExpression(Mat, bSubUV ? UMaterialExpressionTextureSampleParameterSubUV::StaticClass() : UMaterialExpressionTextureSampleParameter2D::StaticClass(), -300, 0);
		if (auto* TexParam = Cast<UMaterialExpressionTextureSampleParameter2D>(TexExpr)) TexParam->ParameterName = TEXT("Texture"); // SubUV derives from it
		if (auto* SubUV = Cast<UMaterialExpressionTextureSampleParameterSubUV>(TexExpr)) SubUV->bBlend = !bStaticCell;
		Mat->bUsedWithNiagaraSprites = true;
		UMaterialExpression* ParticleColorExpr = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionParticleColor::StaticClass(), -300, 200);
		UMaterialExpression* MulRgbExpr = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), 0, 0);
		UMaterialEditingLibrary::ConnectMaterialExpressions(TexExpr, TEXT("RGB"), MulRgbExpr, TEXT("A"));
		UMaterialEditingLibrary::ConnectMaterialExpressions(ParticleColorExpr, TEXT("RGB"), MulRgbExpr, TEXT("B"));
		UMaterialEditingLibrary::ConnectMaterialProperty(MulRgbExpr, TEXT(""), MP_EmissiveColor); // MSM_Unlit ignores BaseColor entirely; only Emissive is visible for either blend mode.
		if (!bAdditive)
		{
			UMaterialExpression* MulAlphaExpr = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), 0, 200);
			UMaterialEditingLibrary::ConnectMaterialExpressions(TexExpr, TEXT("A"), MulAlphaExpr, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(ParticleColorExpr, TEXT("A"), MulAlphaExpr, TEXT("B"));
			UMaterialEditingLibrary::ConnectMaterialProperty(MulAlphaExpr, TEXT(""), MP_Opacity);
		}
		else
		{
			// Additive particles weight by the texture's alpha and fade with ParticleColor.A (opacity over life), like the
			// editor's SrcAlpha/One blend: contribution = texture.rgb * texture.a * colour.rgb * colour.a. Without texture.a the
			// library glows (white RGB wherever alpha > 0) drew as hard flat discs (side-by-side 2026-10-15).
			// (Feeding A into the same multiply's B replaced the colour input: glows ignored their colour.)
			UMaterialExpression* AlphaExpr = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), 0, 200);
			UMaterialEditingLibrary::ConnectMaterialExpressions(TexExpr, TEXT("A"), AlphaExpr, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(ParticleColorExpr, TEXT("A"), AlphaExpr, TEXT("B"));
			UMaterialExpression* FadeExpr = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), 200, 0);
			UMaterialEditingLibrary::ConnectMaterialExpressions(MulRgbExpr, TEXT(""), FadeExpr, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(AlphaExpr, TEXT(""), FadeExpr, TEXT("B"));
			UMaterialEditingLibrary::ConnectMaterialProperty(FadeExpr, TEXT(""), MP_EmissiveColor);
		}
		UMaterialEditingLibrary::RecompileMaterial(Mat);
		SaveAssetObj(Mat);
		return Mat;
	}

	UMaterialInstanceConstant* GetOrCreateTextureMaterial(const FString& DestRoot, UMaterial* Base, UTexture2D* Texture, const FString& BlendTag)
	{
		if (!Base) return nullptr;
		const FString Name = FString::Printf(TEXT("MI_%s_%s"), *Texture->GetName(), *BlendTag);
		const FString PackagePath = DestRoot / TEXT("_Materials");
		if (UMaterialInstanceConstant* Existing = LoadObject<UMaterialInstanceConstant>(nullptr, *((PackagePath / Name) + TEXT(".") + Name)))
		{
			// The base name is versioned, but the instance name is not: refresh it after a material fix.
			UMaterialEditingLibrary::SetMaterialInstanceParent(Existing, Base);
			UMaterialEditingLibrary::SetMaterialInstanceTextureParameterValue(Existing, TEXT("Texture"), Texture);
			SaveAssetObj(Existing);
			return Existing;
		}
		IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
		UMaterialInstanceConstantFactoryNew* Factory = NewObject<UMaterialInstanceConstantFactoryNew>();
		Factory->InitialParent = Base;
		UObject* NewAsset = AssetTools.CreateAsset(Name, PackagePath, UMaterialInstanceConstant::StaticClass(), Factory);
		UMaterialInstanceConstant* MIC = Cast<UMaterialInstanceConstant>(NewAsset);
		if (!MIC) { UE_LOG(LogVfxImporter, Error, TEXT("CreateAsset(MIC %s) failed"), *Name); return nullptr; }
		UMaterialEditingLibrary::SetMaterialInstanceTextureParameterValue(MIC, TEXT("Texture"), Texture);
		SaveAssetObj(MIC);
		return MIC;
	}

	UTexture2D* ImportTexture(const FString& PngFile, const FString& DestRoot)
	{
		// Object names cannot hold '.' etc.: "electric-arc.grey.png" crashed the import ("Object is not packaged").
		FString AssetName = FPaths::GetBaseFilename(PngFile);
		for (const TCHAR C : FString(INVALID_OBJECTNAME_CHARACTERS)) AssetName.ReplaceCharInline(C, TEXT('_'));
		const FString PackagePath = DestRoot / TEXT("Textures");
		if (UTexture2D* Existing = LoadObject<UTexture2D>(nullptr, *((PackagePath / AssetName) + TEXT(".") + AssetName)))
		{
			return Existing;
		}
		UTextureFactory* Factory = NewObject<UTextureFactory>();
		Factory->SuppressImportOverwriteDialog();
		UPackage* Package = CreatePackage(*(PackagePath / AssetName));
		bool bCancelled = false;
		UTexture2D* Tex = Cast<UTexture2D>(Factory->FactoryCreateFile(UTexture2D::StaticClass(), Package, FName(*AssetName), RF_Public | RF_Standalone, PngFile, nullptr, GWarn, bCancelled));
		if (!Tex) { UE_LOG(LogVfxImporter, Error, TEXT("Texture import failed: %s"), *PngFile); return nullptr; }
		Tex->CompressionSettings = TC_EditorIcon; // Preserve sharp alpha edges on flipbook sheets; no mip-chain artifacts on small sheets.
		Tex->MipGenSettings = TMGS_NoMipmaps;
		Tex->PostEditChange();
		FAssetRegistryModule::AssetCreated(Tex);
		SaveAssetObj(Tex);
		return Tex;
	}

	/** Linear sample of a {t, <field>} key list at normalized life t. */
	double SampleKeys(const TArray<TSharedPtr<FJsonValue>>* Keys, double T, const TCHAR* Field, double Fallback)
	{
		if (!Keys || Keys->Num() == 0) return Fallback;
		const auto At = [&](int32 i, const TCHAR* F) { return (*Keys)[i]->AsObject()->GetNumberField(F); };
		if (T <= At(0, TEXT("t"))) return At(0, Field);
		for (int32 i = 1; i < Keys->Num(); i++)
		{
			const double T0 = At(i - 1, TEXT("t")), T1 = At(i, TEXT("t"));
			if (T <= T1) { const double U = T1 > T0 ? (T - T0) / (T1 - T0) : 0.0; return At(i - 1, Field) + (At(i, Field) - At(i - 1, Field)) * U; }
		}
		return At(Keys->Num() - 1, Field);
	}

	/** Average of a {t, v} curve over life 0..1 (trapezoids on a fine grid). */
	double AverageKeys(const TArray<TSharedPtr<FJsonValue>>* Keys, double Fallback)
	{
		if (!Keys || Keys->Num() == 0) return Fallback;
		double Sum = 0.0; const int32 N = 32;
		for (int32 i = 0; i <= N; i++) Sum += SampleKeys(Keys, double(i) / N, TEXT("v"), Fallback) * ((i == 0 || i == N) ? 0.5 : 1.0);
		return Sum / N;
	}

	/** Writes opacity-over-life into every "Scale Alpha" float-curve data interface of the graph (the stock templates'
	 *  Scale Color module reads Scale Alpha from a Float-from-Curve dynamic input over normalized age). */
	int32 SetScaleAlphaCurve(UNiagaraGraph* Graph, const TArray<TSharedPtr<FJsonValue>>* Keys)
	{
		if (!Graph || !Keys || Keys->Num() == 0) return 0;
		int32 Done = 0;
		for (UEdGraphNode* Node : Graph->Nodes)
		{
			UNiagaraNodeInput* In = Cast<UNiagaraNodeInput>(Node);
			if (!In || !In->Input.GetName().ToString().StartsWith(TEXT("Scale Alpha"))) continue;
			UNiagaraDataInterfaceCurve* Curve = Cast<UNiagaraDataInterfaceCurve>(NodeInputDataInterface(In));
			if (!Curve) continue;
			Curve->Modify();
			Curve->Curve.Reset();
			for (const auto& K : *Keys) { const auto O = K->AsObject(); Curve->Curve.AddKey(O->GetNumberField(TEXT("t")), O->GetNumberField(TEXT("v"))); }
			Curve->UpdateLUT();
			Done++;
		}
		UE_LOG(LogVfxImporter, Log, TEXT("    Scale Alpha curve set on %d data interface(s) (%d keys)"), Done, Keys->Num());
		return Done;
	}

	/** Unlit two-sided material for baked ribbon meshes drawn by a Niagara Mesh renderer:
	 *  colour = VertexColor.rgb x ParticleColor.rgb, opacity = VertexColor.a x ParticleColor.a (additive: rgb x opacity). */
	UMaterial* GetOrCreateRibbonMaterial(const FString& DestRoot, bool bAdditive)
	{
		const FString Name = bAdditive ? TEXT("M_VfxStudio_RibbonAdditive") : TEXT("M_VfxStudio_RibbonTranslucent");
		const FString PackagePath = DestRoot / TEXT("_Materials");
		if (UMaterial* Existing = LoadObject<UMaterial>(nullptr, *((PackagePath / Name) + TEXT(".") + Name))) return Existing;
		IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
		UMaterial* Mat = Cast<UMaterial>(AssetTools.CreateAsset(Name, PackagePath, UMaterial::StaticClass(), nullptr));
		if (!Mat) { UE_LOG(LogVfxImporter, Error, TEXT("CreateAsset(Material %s) failed"), *Name); return nullptr; }
		Mat->SetShadingModel(MSM_Unlit);
		Mat->BlendMode = bAdditive ? BLEND_Additive : BLEND_Translucent;
		Mat->TwoSided = true;
		Mat->bUsedWithNiagaraMeshParticles = true;
		UMaterialExpression* Vc = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionVertexColor::StaticClass(), -500, 0);
		UMaterialExpression* Pc = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionParticleColor::StaticClass(), -500, 200);
		UMaterialExpression* Rgb = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), -250, 0);
		UMaterialEditingLibrary::ConnectMaterialExpressions(Vc, TEXT(""), Rgb, TEXT("A")); // VertexColor pins are unnamed: "" = RGB(A), "A" by mask
		UMaterialEditingLibrary::ConnectMaterialExpressions(Pc, TEXT("RGB"), Rgb, TEXT("B"));
		UMaterialExpression* Alpha = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), -250, 200);
		UMaterialEditingLibrary::ConnectMaterialExpressions(Vc, TEXT("A"), Alpha, TEXT("A"));
		UMaterialEditingLibrary::ConnectMaterialExpressions(Pc, TEXT("A"), Alpha, TEXT("B"));
		if (bAdditive)
		{
			UMaterialExpression* Out = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), 0, 0);
			UMaterialEditingLibrary::ConnectMaterialExpressions(Rgb, TEXT(""), Out, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Alpha, TEXT(""), Out, TEXT("B"));
			UMaterialEditingLibrary::ConnectMaterialProperty(Out, TEXT(""), MP_EmissiveColor);
		}
		else
		{
			UMaterialEditingLibrary::ConnectMaterialProperty(Rgb, TEXT(""), MP_EmissiveColor);
			UMaterialEditingLibrary::ConnectMaterialProperty(Alpha, TEXT(""), MP_Opacity);
		}
		UMaterialEditingLibrary::RecompileMaterial(Mat);
		SaveAssetObj(Mat);
		return Mat;
	}

	/** Screen flash (IR flashEmitters): unlit translucent, colour = ParticleColor.rgb, opacity = ParticleColor.a, depth test
	 *  off and after depth of field, so the huge camera-facing sprite tints the whole view over every other object. */
	UMaterial* GetOrCreateFlashMaterial(const FString& DestRoot)
	{
		const FString Name = TEXT("M_VfxStudio_ScreenFlash");
		const FString PackagePath = DestRoot / TEXT("_Materials");
		if (UMaterial* Existing = LoadObject<UMaterial>(nullptr, *((PackagePath / Name) + TEXT(".") + Name))) return Existing;
		IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
		UMaterial* Mat = Cast<UMaterial>(AssetTools.CreateAsset(Name, PackagePath, UMaterial::StaticClass(), nullptr));
		if (!Mat) { UE_LOG(LogVfxImporter, Error, TEXT("CreateAsset(Material %s) failed"), *Name); return nullptr; }
		Mat->SetShadingModel(MSM_Unlit);
		Mat->BlendMode = BLEND_Translucent;
		Mat->TwoSided = true;
		Mat->bDisableDepthTest = true;
		Mat->TranslucencyPass = MTP_AfterDOF;
		Mat->bUsedWithNiagaraSprites = true;
		UMaterialExpression* Pc = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionParticleColor::StaticClass(), -300, 0);
		UMaterialEditingLibrary::ConnectMaterialProperty(Pc, TEXT("RGB"), MP_EmissiveColor);
		UMaterialEditingLibrary::ConnectMaterialProperty(Pc, TEXT("A"), MP_Opacity);
		UMaterialEditingLibrary::RecompileMaterial(Mat);
		SaveAssetObj(Mat);
		return Mat;
	}

	/** One ribbon path: points [x,y,z,width] in cm, its opacity and which of the layer's styles it is drawn in. */
	struct FRibbonPath { TArray<FVector4> Points; double Alpha = 1.0; int32 Style = 0; };
	/** How a strip looks. Tint = the vertex colour (linear, 0..1); the particle colour carries the HDR rest. */
	struct FRibbonStyle { FLinearColor Color = FLinearColor::White; FLinearColor Tint = FLinearColor::White; double EndFade = 0.0; TArray<FVector2D> Cross; };
	struct FRibbonFrame { int32 Tick = 0; int32 End = 0; TArray<FRibbonPath> Paths; double MaxAlpha = 0.0; double Sum = 0.0; };

	/** Bakes the paths of one frame into a static mesh: each path is a cross of two perpendicular strips (visible from
	 *  any side, unlike the preview's camera-facing strip), its full width per point, vertex alpha = path alpha /
	 *  NormAlpha x end fade x the cross-section. Cross = (offset 0..1 of the half-width, alpha) from the centreline out,
	 *  mirrored into vertex rows across the strip: the ribbon material has no texture, so the editor's soft edge and a
	 *  line sheet's thin bright line live in vertex alpha. Empty = one uniform row pair at the edges. */
	UStaticMesh* BuildRibbonMesh(const FString& DestRoot, const FString& AssetName, const FRibbonFrame& F, double NormAlpha, const TArray<FRibbonStyle>& Styles, UMaterialInterface* Mat)
	{
		const FString PackagePath = DestRoot / TEXT("Meshes");
		UStaticMesh* Mesh = OpenStaticMesh(PackagePath / AssetName, AssetName);
		Mesh->GetStaticMaterials().Add(FStaticMaterial(Mat, FName("Ribbon"), FName("Ribbon")));
		FStaticMeshSourceModel& Src = Mesh->AddSourceModel();
		Src.BuildSettings.bRecomputeNormals = false;
		Src.BuildSettings.bRecomputeTangents = false;
		Src.BuildSettings.bGenerateLightmapUVs = false;
		FMeshDescription* MD = Mesh->CreateMeshDescription(0);
		FStaticMeshAttributes Attr(*MD);
		Attr.Register();
		const FPolygonGroupID Group = MD->CreatePolygonGroup();
		Attr.GetPolygonGroupMaterialSlotNames()[Group] = FName("Ribbon");
		auto Positions = Attr.GetVertexPositions();
		auto Uvs = Attr.GetVertexInstanceUVs();
		auto Colors = Attr.GetVertexInstanceColors();
		auto Normals = Attr.GetVertexInstanceNormals();
		auto Tangents = Attr.GetVertexInstanceTangents();
		auto Signs = Attr.GetVertexInstanceBinormalSigns();
		int32 Tris = 0;
		for (const FRibbonPath& Src0 : F.Paths)
		{
			if (Src0.Points.Num() < 2 || Src0.Alpha <= 0.0) continue;
			const FRibbonStyle& Style = Styles[Styles.IsValidIndex(Src0.Style) ? Src0.Style : 0];
			const TArray<FVector2D>& Cross = Style.Cross;
			const double EndFade = Style.EndFade;
			// Rows across the strip, -edge .. 0 .. +edge, with their alpha (trailing zero-alpha samples trimmed to one).
			TArray<FVector2D> Rows;
			if (Cross.Num() >= 2)
			{
				int32 Last = Cross.Num() - 1;
				for (int32 j = 0; j < Cross.Num(); j++) if (Cross[j].Y <= 0.0) { Last = j; break; }
				for (int32 j = Last; j >= 1; j--) Rows.Add(FVector2D(-Cross[j].X, Cross[j].Y));
				for (int32 j = 0; j <= Last; j++) Rows.Add(FVector2D(Cross[j].X, Cross[j].Y));
			}
			else { Rows.Add(FVector2D(-1.0, 1.0)); Rows.Add(FVector2D(1.0, 1.0)); }
			const int32 R = Rows.Num();
			// The mesh build stores vertex colours sRGB-encoded and the material reads the bytes as they are: write the
			// value whose encoding is the tint.
			const FLinearColor Vertex = FLinearColor(Style.Tint.ToFColor(false));
			// The end fade lives in vertex alpha: a 2-point path (Helix core/haze, Pulse rays) had alpha 0 at both of its
			// only vertices and vanished. Short paths are resampled so the fade has interior vertices.
			FRibbonPath P = Src0;
			constexpr int32 MinFadePoints = 17;
			if (EndFade > 0.0 && P.Points.Num() < MinFadePoints)
			{
				TArray<FVector4> Dense;
				const int32 Segs = P.Points.Num() - 1;
				for (int32 j = 0; j < MinFadePoints; j++)
				{
					const double T = double(j) / (MinFadePoints - 1) * Segs;
					const int32 S = FMath::Min(Segs - 1, (int32)T);
					const double Fr = T - S;
					const FVector4& A0 = Src0.Points[S]; const FVector4& A1 = Src0.Points[S + 1];
					Dense.Add(FVector4(A0.X + (A1.X - A0.X) * Fr, A0.Y + (A1.Y - A0.Y) * Fr, A0.Z + (A1.Z - A0.Z) * Fr, A0.W + (A1.W - A0.W) * Fr));
				}
				P.Points = Dense;
			}
			const int32 N = P.Points.Num();
			const double A = FMath::Clamp(P.Alpha / FMath::Max(NormAlpha, 1e-6), 0.0, 1.0);
			for (int32 Side = 0; Side < 2; Side++)
			{
				TArray<TArray<FVertexInstanceID>> Row; Row.SetNum(R);
				for (int32 i = 0; i < N; i++)
				{
					const FVector Pt(P.Points[i].X, P.Points[i].Y, P.Points[i].Z);
					const FVector4& P0 = P.Points[FMath::Max(i - 1, 0)];
					const FVector4& P1 = P.Points[FMath::Min(i + 1, N - 1)];
					FVector T = FVector(P1.X - P0.X, P1.Y - P0.Y, P1.Z - P0.Z).GetSafeNormal();
					if (T.IsNearlyZero()) T = FVector::XAxisVector;
					const FVector Ref = FMath::Abs(T.Z) > 0.9 ? FVector::XAxisVector : FVector::ZAxisVector;
					const FVector S1 = FVector::CrossProduct(T, Ref).GetSafeNormal();
					const FVector Dir = Side == 0 ? S1 : FVector::CrossProduct(T, S1).GetSafeNormal();
					const FVector Off = Dir * (P.Points[i].W * 0.5);
					const double U = double(i) / double(N - 1);
					const double Edge = EndFade > 0.0 ? FMath::Clamp(FMath::Min(U, 1.0 - U) / EndFade, 0.0, 1.0) : 1.0;
					const FVector3f Normal = FVector3f(FVector::CrossProduct(Dir, T).GetSafeNormal());
					for (int32 k = 0; k < R; k++)
					{
						const FVertexID V = MD->CreateVertex();
						Positions[V] = FVector3f(Pt + Off * Rows[k].X);
						const FVertexInstanceID VI = MD->CreateVertexInstance(V);
						Uvs.Set(VI, 0, FVector2f((float)U, (float)(0.5 + 0.5 * Rows[k].X)));
						Colors[VI] = FVector4f(Vertex.R, Vertex.G, Vertex.B, (float)(A * Edge * Rows[k].Y));
						Normals[VI] = Normal;
						Tangents[VI] = FVector3f(T);
						Signs[VI] = 1.f;
						Row[k].Add(VI);
					}
				}
				for (int32 k = 0; k + 1 < R; k++)
					for (int32 i = 0; i + 1 < N; i++)
					{
						MD->CreateTriangle(Group, { Row[k][i], Row[k + 1][i], Row[k + 1][i + 1] });
						MD->CreateTriangle(Group, { Row[k][i], Row[k + 1][i + 1], Row[k][i + 1] });
						Tris += 2;
					}
			}
		}
		if (Tris == 0) return nullptr;
		Mesh->CommitMeshDescription(0);
		Mesh->Build(true);
		FStaticMeshCompilingManager::Get().FinishCompilation({ Mesh }); // saving while the async build runs crashes
		Mesh->PostEditChange();
		FAssetRegistryModule::AssetCreated(Mesh);
		SaveAssetObj(Mesh);
		return Mesh;
	}

	/** One time slice of a ribbon layer: a baked mesh shown by one particle from Start for Life ticks, its opacity
	 *  following the layer's per-frame alpha through Scale Alpha. */
	struct FRibbonSlice { FString Name; int32 Order = 0; UStaticMesh* Mesh = nullptr; int32 Start = 0; int32 Life = 1; FLinearColor Color; TArray<TSharedPtr<FJsonValue>> AlphaKeys; };

	/** Most baked meshes per ribbon layer (each is one emitter, one per shape the layer takes; flicker stays in the alpha).
	 *  Above this, neighbouring shapes merge (a 100-shape helix rib holds each for ~4 ticks). Each slice compiles as its own
	 *  emitter: 64 per layer (Helix: ~130 emitters) ran the import past its 10-minute limit (2026-11-02). */
	constexpr int32 MaxRibbonSlices = 24;
	/** The same for a layer that holds the strips of many layers (IR `styles`), usually the only one in its effect. */
	constexpr int32 MaxMergedSlices = 48;

	/** Preview intensity -> light colour scale and falloff exponent. Colour x peak (x1, exponent 2) lit a pool much wider and
	 *  brighter than the editor's (feature grid light row and the Arcane side-by-side, 2026-10-30). */
	constexpr float UeLightScale = 0.3f, UeLightExponent = 3.0f;

	void BuildRibbonSlices(const FString& DestRoot, const TSharedPtr<FJsonObject>& R, TArray<FRibbonSlice>& Out)
	{
		const FString RName = R->GetStringField(TEXT("name"));
		const bool bAdditive = R->GetStringField(TEXT("blend")) == TEXT("additive");
		UMaterial* Mat = GetOrCreateRibbonMaterial(DestRoot, bAdditive);
		const auto ReadStyle = [](const TSharedPtr<FJsonObject>& J) {
			FRibbonStyle St;
			J->TryGetNumberField(TEXT("endFade"), St.EndFade);
			const TArray<TSharedPtr<FJsonValue>>* CrossJson = nullptr;
			if (J->TryGetArrayField(TEXT("crossSection"), CrossJson))
				for (const auto& V : *CrossJson) { const auto& Q = V->AsArray(); if (Q.Num() >= 2) St.Cross.Add(FVector2D(Q[0]->AsNumber(), Q[1]->AsNumber())); }
			const TSharedPtr<FJsonObject>* C = nullptr;
			if (J->TryGetObjectField(TEXT("color"), C))
			{
				// RGB only: each frame's path alpha (the Scale Alpha track) already includes the layer opacity, and the colour's
				// own alpha applied it twice (Helix core 0.35 -> 0.12, haze 0.1 -> 0.01: invisible). Emission is the editor's
				// colour x (1 + emission) gain (HDR colour).
				double Emission = 0.0; J->TryGetNumberField(TEXT("emission"), Emission);
				const float Gain = (float)(1.0 + FMath::Max(0.0, Emission));
				// The IR colour is sRGB: decode it like the sprites do (FLinearColor(FColor)). Raw sRGB values as linear washed
				// every beam toward white (purple #B48CFF drew lavender; feature grid ribbon rows, 2026-10-30).
				const auto Byte = [&](const TCHAR* K) { return (uint8)FMath::Clamp(FMath::RoundToInt((*C)->GetNumberField(K) * 255.0), 0, 255); };
				St.Color = FLinearColor(FColor(Byte(TEXT("r")), Byte(TEXT("g")), Byte(TEXT("b")))) * Gain;
				St.Color.A = 1.f;
			}
			return St;
		};
		TArray<FRibbonStyle> Styles;
		const TArray<TSharedPtr<FJsonValue>>* StylesJson = nullptr;
		if (R->TryGetArrayField(TEXT("styles"), StylesJson)) for (const auto& V : *StylesJson) Styles.Add(ReadStyle(V->AsObject()));
		const bool bMerged = Styles.Num() > 0;
		if (!bMerged) Styles.Add(ReadStyle(R));
		FLinearColor Color = Styles[0].Color;
		if (bMerged)
		{
			float Peak = 1e-3f;
			for (const FRibbonStyle& St : Styles) Peak = FMath::Max(Peak, FMath::Max3(St.Color.R, St.Color.G, St.Color.B));
			for (FRibbonStyle& St : Styles) { St.Tint = St.Color * (1.f / Peak); St.Tint.A = 1.f; }
			Color = FLinearColor(Peak, Peak, Peak, 1.f);
		}
		const TArray<TSharedPtr<FJsonValue>>* Frames = nullptr;
		if (!R->TryGetArrayField(TEXT("frames"), Frames)) return;
		TArray<FRibbonFrame> Fs;
		const auto ReadPoints = [](const TArray<TSharedPtr<FJsonValue>>& Arr) {
			TArray<FVector4> Pts;
			for (const auto& V : Arr) { const auto& Q = V->AsArray(); if (Q.Num() >= 4) Pts.Add(FVector4(Q[0]->AsNumber(), Q[1]->AsNumber(), Q[2]->AsNumber(), Q[3]->AsNumber())); }
			return Pts;
		};
		for (const auto& FV : *Frames)
		{
			const TSharedPtr<FJsonObject> FO = FV->AsObject();
			FRibbonFrame F; F.Tick = (int32)FO->GetNumberField(TEXT("tick"));
			const TArray<TSharedPtr<FJsonValue>>* Paths = nullptr;
			if (FO->TryGetArrayField(TEXT("paths"), Paths))
			{
				for (const auto& PV : *Paths)
				{
					const TSharedPtr<FJsonObject> PO = PV->AsObject();
					FRibbonPath P; P.Points = ReadPoints(PO->GetArrayField(TEXT("points"))); P.Alpha = PO->GetNumberField(TEXT("alpha"));
					double StyleIndex = 0.0; if (PO->TryGetNumberField(TEXT("style"), StyleIndex)) P.Style = (int32)StyleIndex;
					if (P.Points.Num() >= 2 && P.Alpha > 0.0) F.Paths.Add(P);
				}
			}
			else
			{
				FRibbonPath P; P.Points = ReadPoints(FO->GetArrayField(TEXT("points")));
				if (P.Points.Num() >= 2) F.Paths.Add(P);
			}
			for (const FRibbonPath& P : F.Paths) { F.MaxAlpha = FMath::Max(F.MaxAlpha, P.Alpha); F.Sum += P.Alpha * P.Points.Num(); }
			Fs.Add(F);
		}
		for (int32 i = 0; i < Fs.Num(); i++) Fs[i].End = i + 1 < Fs.Num() ? Fs[i + 1].Tick : Fs[i].Tick + 1;
		int32 S = MAX_int32, E = 0, Visible = 0;
		for (const FRibbonFrame& F : Fs) if (F.MaxAlpha > 0.0) { S = FMath::Min(S, F.Tick); E = FMath::Max(E, F.End); Visible++; }
		if (!Visible) { UE_LOG(LogVfxImporter, Warning, TEXT("   ribbon %s is never visible; skipped"), *RName); return; }
		// One slice per shape: runs of visible frames with the same geometry (alpha alone changing stays in the alpha track).
		// Slicing the visible time into 6 even spans held each shape for a sixth of it: helix waves and shock rings snapped
		// every 12-17 ticks (motion diff, 2026-11-02). Above the cap, neighbouring shapes merge evenly, each slice showing
		// the shape at its start. maxSlices (IR) lowers the cap.
		const auto SameShape = [](const FRibbonFrame& X, const FRibbonFrame& Y) {
			if (X.Paths.Num() != Y.Paths.Num()) return false;
			for (int32 p = 0; p < X.Paths.Num(); p++)
			{
				const FRibbonPath &PX = X.Paths[p], &PY = Y.Paths[p];
				if (PX.Style != PY.Style || PX.Points.Num() != PY.Points.Num() || !FMath::IsNearlyEqual(PX.Alpha / X.MaxAlpha, PY.Alpha / Y.MaxAlpha, 0.01)) return false;
				for (int32 q = 0; q < PX.Points.Num(); q++) if (!PX.Points[q].Equals(PY.Points[q], 0.05)) return false;
			}
			return true;
		};
		struct FShapeRun { int32 First, Start, End; };
		TArray<FShapeRun> Runs;
		for (int32 i = 0; i < Fs.Num(); i++)
		{
			if (Fs[i].MaxAlpha <= 0.0) continue;
			if (Runs.Num() && Runs.Last().End == Fs[i].Tick && SameShape(Fs[Runs.Last().First], Fs[i])) // contiguous, same shape
				Runs.Last().End = Fs[i].End;
			else Runs.Add({ i, Fs[i].Tick, Fs[i].End });
		}
		double WantSlices = 0.0;
		const int32 Hard = bMerged ? MaxMergedSlices : MaxRibbonSlices;
		const int32 Cap = R->TryGetNumberField(TEXT("maxSlices"), WantSlices) && WantSlices > 0.0 ? FMath::Min(Hard, (int32)WantSlices) : Hard;
		const int32 N = FMath::Min(Cap, Runs.Num());
		for (int32 k = 0; k < N; k++)
		{
			const FShapeRun &R0 = Runs[Runs.Num() * k / N], &R1 = Runs[Runs.Num() * (k + 1) / N - 1];
			const int32 A = R0.Start, B = R1.End;
			if (B <= A) continue;
			const FRibbonFrame* Rep = &Fs[R0.First];
			FRibbonSlice Slice;
			Slice.Name = FString::Printf(TEXT("%s_s%d"), *RName, k);
			R->TryGetNumberField(TEXT("order"), Slice.Order);
			Slice.Mesh = BuildRibbonMesh(DestRoot, TEXT("SM_") + Slice.Name, *Rep, Rep->MaxAlpha, Styles, Mat);
			if (!Slice.Mesh) continue;
			Slice.Start = A; Slice.Life = B - A; Slice.Color = Color;
			// Step track of each frame's peak path alpha over the slice (normalized age).
			for (const FRibbonFrame& F : Fs)
			{
				const int32 F0 = FMath::Max(F.Tick, A), F1 = FMath::Min(F.End, B);
				if (F1 <= F0) continue;
				for (const double T : { double(F0 - A) / Slice.Life, FMath::Max(double(F0 - A), double(F1 - A) - 0.01) / Slice.Life })
				{
					TSharedPtr<FJsonObject> Key = MakeShared<FJsonObject>();
					Key->SetNumberField(TEXT("t"), T); Key->SetNumberField(TEXT("v"), F.MaxAlpha);
					Slice.AlphaKeys.Add(MakeShared<FJsonValueObject>(Key));
				}
			}
			Out.Add(Slice);
		}
		UE_LOG(LogVfxImporter, Display, TEXT("   ribbon %s: %d frame(s) visible over ticks %d-%d, %d shape(s) -> %d baked slice(s)"), *RName, Visible, S, E, Runs.Num(), N);
	}

	/** Colour and opacity over life, exact: Scale Color switched to "RGBA Linear Color Curve" with a colour-curve data
	 *  interface sampled by normalized age (sRGB keys -> linear). Returns false (caller keeps the averaged colour and the
	 *  Scale Alpha curve) when the module or its curve input cannot be set. */
	bool SetColorOverLifeCurve(UNiagaraGraph* Graph, const TArray<TSharedPtr<FJsonValue>>* ColorKeys, const TArray<TSharedPtr<FJsonValue>>* OpacityKeys)
	{
		if (!Graph || !ColorKeys || ColorKeys->Num() == 0) return false;
		UNiagaraNodeFunctionCall* Fn = nullptr;
		for (UEdGraphNode* Node : Graph->Nodes) if (auto* F = Cast<UNiagaraNodeFunctionCall>(Node)) if (F->GetFunctionName().Contains(TEXT("ScaleColor"))) { Fn = F; break; }
		if (!Fn || !SetStaticSwitch(Graph, TEXT("ScaleColor"), TEXT("Scale Mode"), TEXT("NewEnumerator2"))) return false;
		const FNiagaraParameterHandle Handle = FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(FName(TEXT("Linear Color Curve"))), Fn);
		UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Fn, Handle, FNiagaraTypeDefinition(UNiagaraDataInterfaceColorCurve::StaticClass()), FGuid(), FGuid());
		if (Pin.LinkedTo.Num()) Pin.BreakAllPinLinks();
		UNiagaraDataInterface* DI = nullptr;
		FNiagaraStackGraphUtilities::SetDataInterfaceValueForFunctionInput(Pin, UNiagaraDataInterfaceColorCurve::StaticClass(), Handle.GetParameterHandleString().ToString(), DI);
		UNiagaraDataInterfaceColorCurve* Curve = Cast<UNiagaraDataInterfaceColorCurve>(DI);
		if (!Curve) { UE_LOG(LogVfxImporter, Warning, TEXT("    ScaleColor: could not create the colour curve")); return false; }
		TArray<double> Times;
		const auto AddTimes = [&Times](const TArray<TSharedPtr<FJsonValue>>* Keys) { if (Keys) for (const auto& K : *Keys) Times.AddUnique(K->AsObject()->GetNumberField(TEXT("t"))); };
		AddTimes(ColorKeys); AddTimes(OpacityKeys);
		Times.Sort();
		Curve->Modify();
		Curve->RedCurve.Reset(); Curve->GreenCurve.Reset(); Curve->BlueCurve.Reset(); Curve->AlphaCurve.Reset();
		for (const double T : Times)
		{
			const FLinearColor C(FColor(
				(uint8)FMath::Clamp(SampleKeys(ColorKeys, T, TEXT("r"), 1.0) * 255.0, 0.0, 255.0),
				(uint8)FMath::Clamp(SampleKeys(ColorKeys, T, TEXT("g"), 1.0) * 255.0, 0.0, 255.0),
				(uint8)FMath::Clamp(SampleKeys(ColorKeys, T, TEXT("b"), 1.0) * 255.0, 0.0, 255.0)));
			Curve->RedCurve.AddKey(T, C.R); Curve->GreenCurve.AddKey(T, C.G); Curve->BlueCurve.AddKey(T, C.B);
			Curve->AlphaCurve.AddKey(T, SampleKeys(OpacityKeys, T, TEXT("v"), 1.0));
		}
		Curve->UpdateLUT();
		UE_LOG(LogVfxImporter, Display, TEXT("    ScaleColor: colour + opacity curve over life (%d keys)"), Times.Num());
		return true;
	}

	/** Grows Box by every x,y,z triple in the package (positions, burst points, source/light tracks, ribbon points),
	 *  and Margin by the largest sprite size and particle travel (speed x life). Colours/directions also land in the
	 *  box; that only enlarges it. */
	void GrowEffectBounds(const TSharedPtr<FJsonValue>& V, FBox& Box, double& Margin)
	{
		if (!V.IsValid()) return;
		if (V->Type == EJson::Array)
		{
			const auto& A = V->AsArray();
			if (A.Num() == 3 && A[0]->Type == EJson::Number && A[1]->Type == EJson::Number && A[2]->Type == EJson::Number)
				Box += FVector(A[0]->AsNumber(), A[1]->AsNumber(), A[2]->AsNumber());
			else for (const auto& C : A) GrowEffectBounds(C, Box, Margin);
		}
		else if (V->Type == EJson::Object)
		{
			const auto O = V->AsObject();
			double Size = 0.0, Speed = 0.0, Life = 0.0;
			if (O->TryGetNumberField(TEXT("sizeCmMax"), Size)) Margin = FMath::Max(Margin, Size);
			if (O->TryGetNumberField(TEXT("speedCmSMax"), Speed) && O->TryGetNumberField(TEXT("lifetimeSecMax"), Life)) Margin = FMath::Max(Margin, Speed * Life);
			for (const auto& Kv : O->Values) GrowEffectBounds(Kv.Value, Box, Margin);
		}
	}

	/** Effect length of the package being imported (ticks), for windows that run to the end. */
	int32 GDocTicks = 600;

	/** Plays the emitter once inside [StartTick, EndTick): Emitter State "Once" with a loop delay of the start and a loop
	 *  duration of the window (the stock templates loop forever or for a fixed 1-2 s). Bursts are timed relative to the
	 *  start (SetBurstTimes). */
	void SetEmitterWindow(UNiagaraGraph* Graph, int32 StartTick, int32 EndTick)
	{
		const auto F = FNiagaraTypeDefinition::GetFloatDef();
		// End spawning at the window boundary, but let already-born sprites/trail points finish their lives.
		SetStaticSwitch(Graph, TEXT("EmitterState"), TEXT("Inactive Response"), TEXT("NewEnumerator0")); // Complete
		SetStaticSwitch(Graph, TEXT("EmitterState"), TEXT("Loop Behavior"), TEXT("NewEnumerator1"));    // Once
		SetStaticSwitch(Graph, TEXT("EmitterState"), TEXT("Loop Duration Mode"), TEXT("NewEnumerator0")); // Fixed
		SetStaticSwitch(Graph, TEXT("EmitterState"), TEXT("Life Cycle Mode"), TEXT("NewEnumerator1"));    // Self
		OverrideLiteral(Graph, TEXT("EmitterState"), TEXT("Loop Duration"), F, FloatLit(FMath::Max(1, EndTick - StartTick) / 60.0));
		if (StartTick > 0)
		{
			SetStaticSwitch(Graph, TEXT("EmitterState"), TEXT("UseLoopDelay"), TEXT("true"));
			OverrideLiteral(Graph, TEXT("EmitterState"), TEXT("Loop Delay"), F, FloatLit(StartTick / 60.0));
		}
	}

	bool ApplyPositionTrack(FVersionedNiagaraEmitterData* Data, const TArray<TSharedPtr<FJsonValue>>& Track);

	/** A light: one particle born when the light turns on, living until it turns off, drawn only by a Light renderer
	 *  (colour x peak intensity, radius, brightness following the intensity track through Scale Alpha). */
	void BuildLightEmitter(FNiagaraEmitterHandle& Handle, FVersionedNiagaraEmitterData* Data, const TSharedPtr<FJsonObject>& L)
	{
		const auto F = FNiagaraTypeDefinition::GetFloatDef();
		const TArray<TSharedPtr<FJsonValue>>* Track = nullptr;
		L->TryGetArrayField(TEXT("intensity"), Track);
		double Peak = 0.0; int32 On = -1, Off = -1;
		if (Track) for (const auto& Entry : *Track)
		{
			const auto& Pair = Entry->AsArray();
			if (Pair.Num() != 2) continue;
			const int32 Tick = (int32)Pair[0]->AsNumber(); const double V = Pair[1]->AsNumber();
			if (V > 0.0) { if (On < 0) On = Tick; Off = Tick + 1; Peak = FMath::Max(Peak, V); }
		}
		if (On < 0 || Peak <= 0.0) { UE_LOG(LogVfxImporter, Warning, TEXT("   light %s never turns on; skipped"), *L->GetStringField(TEXT("name"))); return; }
		const double Life = FMath::Max(1.0 / 60.0, (Off - On) / 60.0);
		UNiagaraScriptSource* Source = Data->SpawnScriptProps.Script ? Cast<UNiagaraScriptSource>(Data->SpawnScriptProps.Script->GetLatestSource()) : nullptr;
		UNiagaraGraph* Graph = Source ? Source->NodeGraph : nullptr;
		OverrideLiteral(Graph, TEXT("SpawnBurst_Instantaneous"), TEXT("Spawn Count"), FNiagaraTypeDefinition::GetIntDef(), TEXT("1"));
		OverrideLiteral(Graph, TEXT("SpawnBurst_Instantaneous"), TEXT("Spawn Time"), F, TEXT("0.0"));
		SetEmitterWindow(Graph, On, Off + 1);
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Mode"), TEXT("NewEnumerator1")); // Random: reads Min/Max (SimpleSpriteBurst ships Direct Set)
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Min"), F, FloatLit(Life));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Max"), F, FloatLit(Life));
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Color Mode"), TEXT("NewEnumerator1")); // Direct Set
		const TArray<TSharedPtr<FJsonValue>>* LightPos = nullptr;
		if (L->TryGetArrayField(TEXT("positionCm"), LightPos) && !JsonVec3(LightPos).IsNearlyZero())
		{
			SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("UsePositionOffset"), TEXT("true"));
			OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Position Offset"), FNiagaraTypeDefinition::GetVec3Def(), Vec3Lit(JsonVec3(LightPos)));
		}
		const TArray<TSharedPtr<FJsonValue>>* Rgb = nullptr; L->TryGetArrayField(TEXT("color"), Rgb);
		const FLinearColor Base = (Rgb && Rgb->Num() >= 3) ? FLinearColor(FColor((uint8)((*Rgb)[0]->AsNumber() * 255), (uint8)((*Rgb)[1]->AsNumber() * 255), (uint8)((*Rgb)[2]->AsNumber() * 255))) : FLinearColor::White;
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Color"), FNiagaraTypeDefinition::GetColorDef(), ColorLit(FLinearColor(Base.R * Peak * UeLightScale, Base.G * Peak * UeLightScale, Base.B * Peak * UeLightScale, 1.0f)));
		// Intensity over the light's life -> Scale Alpha (normalized age), with alpha scaling the light's brightness.
		TArray<TSharedPtr<FJsonValue>> Keys;
		if (Track) for (const auto& Entry : *Track)
		{
			const auto& Pair = Entry->AsArray();
			const double Tick = Pair[0]->AsNumber();
			if (Tick < On || Tick > Off) continue;
			TSharedPtr<FJsonObject> K = MakeShared<FJsonObject>();
			K->SetNumberField(TEXT("t"), FMath::Clamp((Tick - On) / FMath::Max(1, Off - On), 0.0, 1.0));
			K->SetNumberField(TEXT("v"), Pair[1]->AsNumber() / Peak);
			Keys.Add(MakeShared<FJsonValueObject>(K));
		}
		SetScaleAlphaCurve(Graph, &Keys);
		const TArray<TSharedPtr<FJsonValue>>* SourceTrack = nullptr;
		if (L->TryGetArrayField(TEXT("sourceTrack"), SourceTrack) && SourceTrack->Num() > 0)
			if (!ApplyPositionTrack(Data, *SourceTrack)) UE_LOG(LogVfxImporter, Warning, TEXT("   light update track could not be set: %s"), *L->GetStringField(TEXT("name")));
		for (UNiagaraRendererProperties* R : Data->GetRenderers()) if (R) R->SetIsEnabled(false); // no visible sprite
		const FVersionedNiagaraEmitter Inst = Handle.GetInstance();
		UNiagaraLightRendererProperties* Light = NewObject<UNiagaraLightRendererProperties>(Inst.Emitter, NAME_None, RF_Transactional);
		Light->RadiusScale = (float)(L->GetNumberField(TEXT("radiusCm")) / 100.0);
		Light->bAlphaScalesBrightness = true;
		// Exponent falloff: colour x peak is the brightness at the centre (inverse-square needs lumen-scale values).
		Light->bUseInverseSquaredFalloff = false;
		Light->DefaultExponent = UeLightExponent;
		Inst.Emitter->AddRenderer(Light, Inst.Version);
		UE_LOG(LogVfxImporter, Display, TEXT("   light %s: ticks %d-%d, peak %.2f, radius %.0f cm"), *L->GetStringField(TEXT("name")), On, Off, Peak, L->GetNumberField(TEXT("radiusCm")));
	}

	/** A ribbon slice: one static particle at the effect origin drawing the baked mesh (its points are already in
	 *  effect space) through a Mesh renderer; the layer's colour, opacity flicker via Scale Alpha. */
	void BuildRibbonEmitter(FNiagaraEmitterHandle& Handle, FVersionedNiagaraEmitterData* Data, const FRibbonSlice& S)
	{
		const auto F = FNiagaraTypeDefinition::GetFloatDef();
		UNiagaraScriptSource* Source = Data->SpawnScriptProps.Script ? Cast<UNiagaraScriptSource>(Data->SpawnScriptProps.Script->GetLatestSource()) : nullptr;
		UNiagaraGraph* Graph = Source ? Source->NodeGraph : nullptr;
		const double Life = FMath::Max(1, S.Life) / 60.0;
		OverrideLiteral(Graph, TEXT("SpawnBurst_Instantaneous"), TEXT("Spawn Count"), FNiagaraTypeDefinition::GetIntDef(), TEXT("1"));
		OverrideLiteral(Graph, TEXT("SpawnBurst_Instantaneous"), TEXT("Spawn Time"), F, TEXT("0.0"));
		SetEmitterWindow(Graph, S.Start, S.Start + FMath::Max(1, S.Life) + 1);
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Mode"), TEXT("NewEnumerator1")); // Random: reads Min/Max (SimpleSpriteBurst ships Direct Set)
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Min"), F, FloatLit(Life));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Max"), F, FloatLit(Life));
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Color Mode"), TEXT("NewEnumerator1")); // Direct Set
		// A sprite template need not initialize MeshScale. The baked mesh is already in centimetres.
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Mesh Scale Mode"), TEXT("NewEnumerator3")); // Uniform
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Mesh Uniform Scale"), F, TEXT("1.0"));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Color"), FNiagaraTypeDefinition::GetColorDef(), ColorLit(S.Color));
		// Write the mesh renderer's actual attributes after the sprite initializer. Its mesh switches can be
		// hidden by the template's renderer selection, so setting a hidden input alone does not establish a scale.
		UNiagaraScript* Spawn = Data->SpawnScriptProps.Script;
		UNiagaraNodeOutput* Out = Graph && Spawn ? Graph->FindEquivalentOutputNode(ENiagaraScriptUsage::ParticleSpawnScript, Spawn->GetUsageId()) : nullptr;
		if (Out)
		{
			TArray<FNiagaraVariable> Vars;
			Vars.Add(FNiagaraVariable(FNiagaraTypeDefinition::GetVec3Def(), TEXT("Particles.Scale")));
			Vars.Add(FNiagaraVariable(FNiagaraTypeDefinition::GetQuatDef(), TEXT("Particles.MeshOrientation")));
			TArray<FString> Defaults;
			Defaults.Add(TEXT("1.0,1.0,1.0"));
			Defaults.Add(TEXT("0.0,0.0,0.0,1.0"));
			FNiagaraStackGraphUtilities::AddParameterModuleToStack(Vars, *Out, INDEX_NONE, Defaults);
		}
		else UE_LOG(LogVfxImporter, Error, TEXT("   ribbon slice %s: no particle spawn output for mesh attributes"), *S.Name);
		SetScaleAlphaCurve(Graph, &S.AlphaKeys);
		for (UNiagaraRendererProperties* R : Data->GetRenderers()) if (R) R->SetIsEnabled(false);
		const FVersionedNiagaraEmitter Inst = Handle.GetInstance();
		UNiagaraMeshRendererProperties* MeshR = NewObject<UNiagaraMeshRendererProperties>(Inst.Emitter, NAME_None, RF_Transactional);
		FNiagaraMeshRendererMeshProperties M;
		M.Mesh = S.Mesh;
		MeshR->Meshes.Reset();
		MeshR->Meshes.Add(M);
		Inst.Emitter->AddRenderer(MeshR, Inst.Version);
		UE_LOG(LogVfxImporter, Display, TEXT("   ribbon slice %s: ticks %d+%d"), *S.Name, S.Start, S.Life);
	}

	/** The modules of one stack (output node usage) in execution order: walks the parameter-map chain back from the
	 *  output node (GetOrderedModuleNodes is not exported). */
	TArray<UNiagaraNodeFunctionCall*> OrderedModules(UNiagaraNodeOutput* Output)
	{
		TArray<UNiagaraNodeFunctionCall*> Out;
		UEdGraphNode* Node = Output;
		for (int32 Guard = 0; Node && Guard < 256; Guard++)
		{
			UEdGraphPin* MapIn = nullptr;
			for (UEdGraphPin* Pin : Node->Pins)
				if (Pin->Direction == EGPD_Input && Pin->PinType.PinSubCategoryObject == FNiagaraTypeDefinition::GetParameterMapStruct() && Pin->LinkedTo.Num()) { MapIn = Pin; break; }
			Node = MapIn ? MapIn->LinkedTo[0]->GetOwningNode() : nullptr;
			if (UNiagaraNodeFunctionCall* Fn = Cast<UNiagaraNodeFunctionCall>(Node)) Out.Insert(Fn, 0);
		}
		return Out;
	}

	/** Sets one module input literal when the module really has that input (logged either way). */
	bool OverrideOnNode(UNiagaraNodeFunctionCall* Fn, const TCHAR* InputName, const FNiagaraTypeDefinition& Type, const FString& Literal)
	{
		TArray<FNiagaraVariable> Inputs;
		FNiagaraStackGraphUtilities::GetStackFunctionInputs(*Fn, Inputs, FCompileConstantResolver(), FNiagaraStackGraphUtilities::ENiagaraGetStackFunctionInputPinsOptions::ModuleInputsOnly);
		const FString Want = FString(TEXT("Module.")) + InputName;
		if (!Inputs.ContainsByPredicate([&](const FNiagaraVariable& V) { return V.GetName().ToString() == Want; }))
		{
			FString Have; for (const FNiagaraVariable& V : Inputs) Have += V.GetName().ToString() + TEXT(" ");
			UE_LOG(LogVfxImporter, Warning, TEXT("    %s has no input '%s' (has: %s)"), *Fn->GetFunctionName(), InputName, *Have);
			return false;
		}
		const FNiagaraParameterHandle Handle = FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(FName(InputName)), Fn);
		UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Fn, Handle, Type, FGuid(), FGuid());
		// A linked dynamic input takes precedence over DefaultValue (as in OverrideLiteral above).
		Pin.BreakAllPinLinks();
		Pin.DefaultValue = Literal;
		UE_LOG(LogVfxImporter, Display, TEXT("    %s.%s = %s"), *Fn->GetFunctionName(), InputName, *Literal);
		return true;
	}

	/** Sets a SIMULATION-space position input (PointAttraction AttractorPosition, Vortex Origin: the modules subtract
	 *  Particles.Position from it untransformed, module graph dump 2026-11-02) to a point given relative to the effect
	 *  origin, through the stock TransformPosition dynamic input (Local -> Simulation): right for local- and world-space
	 *  emitters wherever the actor stands. Local -> World put the pull point 130 cm (the Source height) above the orb in
	 *  local-space emitters and the gather motes drifted up instead of converging. */
	UEdGraphPin& TrailInputPin(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type);
	bool SetOwnerRelativePosition(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FVector& Local)
	{
		UNiagaraScript* Script = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/Transforms/TransformPosition.TransformPosition"));
		if (!Fn || !Script) return false;
		const auto P3 = FNiagaraTypeDefinition::GetPositionDef();
		UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Fn,
			FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(FName(Input)), Fn), P3, FGuid(), FGuid());
		if (Pin.LinkedTo.Num()) Pin.BreakAllPinLinks();
		UNiagaraNodeFunctionCall* Dyn = nullptr;
		FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(Pin, Script, Dyn);
		if (!Dyn) return false;
		const FNiagaraTypeDefinition SpaceType(StaticEnum<ENiagaraCoordinateSpace>());
		const auto Space = [&](ENiagaraCoordinateSpace V) {
			FNiagaraVariable Var(SpaceType, TEXT("Space")); Var.SetValue(FNiagaraInt32{ (int32)V });
			FString Str; GetDefault<UEdGraphSchema_Niagara>()->TryGetPinDefaultValueFromNiagaraVariable(Var, Str);
			return Str;
		};
		// The point itself goes in as a plain vector through ConvertVectorToPosition (as the sourceTrack does): a literal on a
		// Position-typed pin compiled as (0,0,0) - the motes pulled toward the Source, up-left of the orb, whatever was set
		// (and ShapeLocation's Position Offset never moved anything either).
		UNiagaraScript* ToPos = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/Transforms/ConvertVectorToPosition.ConvertVectorToPosition"));
		UNiagaraNodeFunctionCall* Conv = nullptr;
		if (ToPos) FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Dyn, TEXT("Position"), P3), ToPos, Conv);
		const bool bOk = Conv && OverrideOnNode(Conv, TEXT("Input Position"), FNiagaraTypeDefinition::GetVec3Def(), Vec3Lit(Local))
			&& OverrideOnNode(Dyn, TEXT("Source Space"), SpaceType, Space(ENiagaraCoordinateSpace::Local))
			&& OverrideOnNode(Dyn, TEXT("Destination Space"), SpaceType, Space(ENiagaraCoordinateSpace::Simulation));
		UE_LOG(LogVfxImporter, Display, TEXT("    %s.%s = owner-relative %s (%s)"), *Fn->GetFunctionName(), Input, *Local.ToString(), bOk ? TEXT("ok") : TEXT("FAILED"));
		return bOk;
	}

	/** Adds a stock module to the particle update stack just before Solve Forces and Velocity (forces must be summed
	 *  before the solver integrates them). */
	UNiagaraNodeFunctionCall* AddForceModule(FVersionedNiagaraEmitterData* Data, const TCHAR* ScriptPath)
	{
		UNiagaraScript* Update = Data->UpdateScriptProps.Script;
		UNiagaraScriptSource* Source = Update ? Cast<UNiagaraScriptSource>(Update->GetLatestSource()) : nullptr;
		UNiagaraNodeOutput* Output = Source && Source->NodeGraph ? Source->NodeGraph->FindEquivalentOutputNode(ENiagaraScriptUsage::ParticleUpdateScript, Update->GetUsageId()) : nullptr;
		UNiagaraScript* Module = LoadObject<UNiagaraScript>(nullptr, ScriptPath);
		if (!Output || !Module) { UE_LOG(LogVfxImporter, Warning, TEXT("    cannot add %s (update stack %s, module %s)"), ScriptPath, Output ? TEXT("ok") : TEXT("missing"), Module ? TEXT("ok") : TEXT("missing")); return nullptr; }
		const TArray<UNiagaraNodeFunctionCall*> Mods = OrderedModules(Output);
		const int32 Solve = Mods.IndexOfByPredicate([](UNiagaraNodeFunctionCall* F) { return F->GetFunctionName().Contains(TEXT("SolveForcesAndVelocity")); });
		UNiagaraNodeFunctionCall* Fn = FNiagaraStackGraphUtilities::AddScriptModuleToStack(Module, *Output, Solve);
		UE_LOG(LogVfxImporter, Display, TEXT("    + module %s at %d of %d"), Fn ? *Fn->GetFunctionName() : TEXT("(failed)"), Solve, Mods.Num());
		return Fn;
	}

	/** Most extra Spawn Burst modules per emitter (many-burst emitters are exported as a rate instead, see fromPlan.ts). */
	constexpr int32 MaxExtraBursts = 31;

	/** Logs a module node's inputs, static-switch pins and their enum entries (to find what a stock module offers). */
	void LogModule(UNiagaraNodeFunctionCall* Fn)
	{
		TArray<FNiagaraVariable> Inputs;
		FNiagaraStackGraphUtilities::GetStackFunctionInputs(*Fn, Inputs, FCompileConstantResolver(), FNiagaraStackGraphUtilities::ENiagaraGetStackFunctionInputPinsOptions::ModuleInputsOnly);
		FString Text;
		for (const FNiagaraVariable& V : Inputs) Text += FString::Printf(TEXT("[%s:%s] "), *V.GetName().ToString(), *V.GetType().GetName());
		for (UEdGraphPin* Pin : Fn->Pins)
		{
			Text += FString::Printf(TEXT("{%s='%s'} "), *Pin->PinName.ToString(), *Pin->DefaultValue);
			if (const UEnum* En = Cast<UEnum>(Pin->PinType.PinSubCategoryObject.Get()))
				for (int32 k = 0; k < En->NumEnums() - 1; k++) Text += FString::Printf(TEXT("<%s=%s>"), *En->GetNameStringByIndex(k), *En->GetDisplayNameTextByIndex(k).ToString());
		}
		UE_LOG(LogVfxImporter, Warning, TEXT("MODULE %s: %s"), *Fn->GetFunctionName(), *Text);
	}

	/** VFX_UE_DUMP_MODULES=1: logs a module's own graph (every node, its pins' defaults and what each output feeds) to read a
	 *  stock module's real formula instead of guessing it from footage. */
	void DumpModuleGraph(UNiagaraNodeFunctionCall* Fn)
	{
		if (!Fn || FPlatformMisc::GetEnvironmentVariable(TEXT("VFX_UE_DUMP_MODULES")) != TEXT("1")) return;
		UNiagaraGraph* G = Fn->GetCalledGraph();
		if (!G) return;
		const auto Title = [](const UEdGraphNode* N) { return N->GetNodeTitle(ENodeTitleType::ListView).ToString().Replace(TEXT("\n"), TEXT(" ")); };
		for (UEdGraphNode* N : G->Nodes)
		{
			FString Text = FString::Printf(TEXT("GRAPH %s #%s [%s] %s:"), *Fn->GetFunctionName(), *N->GetName(), *N->GetClass()->GetName(), *Title(N));
			for (UEdGraphPin* P : N->Pins)
			{
				Text += FString::Printf(TEXT(" %s%s"), P->Direction == EGPD_Input ? TEXT("<") : TEXT(">"), *P->PinName.ToString());
				if (P->Direction == EGPD_Input && !P->DefaultValue.IsEmpty() && !P->LinkedTo.Num()) Text += TEXT("=") + P->DefaultValue;
				for (UEdGraphPin* L : P->LinkedTo) if (L && L->GetOwningNode()) Text += FString::Printf(TEXT("%s#%s.%s"), P->Direction == EGPD_Input ? TEXT("<-") : TEXT("->"), *L->GetOwningNode()->GetName(), *L->PinName.ToString());
			}
			UE_LOG(LogVfxImporter, Warning, TEXT("%s"), *Text);
		}
	}

	/** Turbulence, attraction, swirl and ground collision: stock force/collision modules in the update stack. */
	/** A variants sheet (soft-glow: four glow styles, not animation frames) or an fps-0 sheet draws ONE cell per
	 *  particle in the editor (spriteCell): variantFrame / startFrame, else a random cell (-1) when randomStartFrame or
	 *  variantFrame -1, else cell 0. Playing such a sheet as a flipbook morphed the Orb's ball into the ring cell and
	 *  lost it (2026-10-29). Returns false for a real flipbook. */
	/** Ambient fill of lit mesh particles (emissive = MeshAmbient x particle colour). */
	constexpr float MeshAmbient = 0.3f;
	/** Mesh particles: lit (or unlit) surface whose colour is the particle colour (colour over life). */
	UMaterial* GetOrCreateMeshParticleMaterial(const FString& DestRoot, bool bLit)
	{
		const FString Name = bLit ? TEXT("M_VfxStudio_MeshParticleLit") : TEXT("M_VfxStudio_MeshParticleUnlit");
		const FString PackagePath = DestRoot / TEXT("_Materials");
		if (UMaterial* Existing = LoadObject<UMaterial>(nullptr, *((PackagePath / Name) + TEXT(".") + Name))) return Existing;
		IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
		UMaterial* Mat = Cast<UMaterial>(AssetTools.CreateAsset(Name, PackagePath, UMaterial::StaticClass(), nullptr));
		if (!Mat) return nullptr;
		Mat->SetShadingModel(bLit ? MSM_DefaultLit : MSM_Unlit);
		Mat->BlendMode = BLEND_Opaque;
		Mat->TwoSided = true;
		Mat->bUsedWithNiagaraMeshParticles = true;
		UMaterialExpression* Pc = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionParticleColor::StaticClass(), -400, 0);
		UMaterialEditingLibrary::ConnectMaterialProperty(Pc, TEXT("RGB"), bLit ? MP_BaseColor : MP_EmissiveColor);
		if (bLit)
		{
			// The editor's ambient fill: faces turned from the light keep MeshAmbient x colour (randomly oriented rocks
			// showed black sides next to blown-out ones, feature grid 2026-10-30).
			auto* K = Cast<UMaterialExpressionConstant>(UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionConstant::StaticClass(), -400, 200));
			K->R = MeshAmbient;
			UMaterialExpression* Amb = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), -200, 100);
			UMaterialEditingLibrary::ConnectMaterialExpressions(Pc, TEXT("RGB"), Amb, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(K, TEXT(""), Amb, TEXT("B"));
			UMaterialEditingLibrary::ConnectMaterialProperty(Amb, TEXT(""), MP_EmissiveColor);
		}
		UMaterialEditingLibrary::RecompileMaterial(Mat);
		SaveAssetObj(Mat);
		return Mat;
	}

	/** A built-in mesh shipped as Meshes/<file>.obj (editor metres, +Y up, right-handed): editor -> Unreal is
	 *  (x, z, y) x 100 with the height stretched by ScaleY; the axis swap mirrors, so each triangle's winding is reversed. */
	UStaticMesh* BuildObjMesh(const FString& DestRoot, const FString& AssetName, const FString& ObjText, double ScaleY, UMaterialInterface* Mat)
	{
		TArray<FVector> V, N;
		TArray<FIntVector> FacesV, FacesN;
		TArray<FString> Lines;
		ObjText.ParseIntoArrayLines(Lines);
		for (const FString& L : Lines)
		{
			TArray<FString> T;
			L.ParseIntoArrayWS(T);
			if (T.Num() >= 4 && T[0] == TEXT("v")) V.Add(FVector(FCString::Atod(*T[1]) * 100.0, FCString::Atod(*T[3]) * 100.0, FCString::Atod(*T[2]) * 100.0 * ScaleY));
			else if (T.Num() >= 4 && T[0] == TEXT("vn")) N.Add(FVector(FCString::Atod(*T[1]), FCString::Atod(*T[3]), FCString::Atod(*T[2]) / FMath::Max(1e-3, ScaleY)).GetSafeNormal());
			else if (T.Num() >= 4 && T[0] == TEXT("f"))
			{
				int32 Vi[3], Ni[3];
				for (int32 k = 0; k < 3; k++) { TArray<FString> P; T[k + 1].ParseIntoArray(P, TEXT("/"), false); Vi[k] = FCString::Atoi(*P[0]) - 1; Ni[k] = P.Num() >= 3 ? FCString::Atoi(*P[2]) - 1 : Vi[k]; }
				FacesV.Add(FIntVector(Vi[0], Vi[2], Vi[1])); FacesN.Add(FIntVector(Ni[0], Ni[2], Ni[1]));
			}
		}
		if (!FacesV.Num()) return nullptr;
		UStaticMesh* Mesh = OpenStaticMesh(DestRoot / TEXT("Meshes") / AssetName, AssetName);
		Mesh->GetStaticMaterials().Add(FStaticMaterial(Mat, FName("Surface"), FName("Surface")));
		FStaticMeshSourceModel& Src = Mesh->AddSourceModel();
		Src.BuildSettings.bRecomputeNormals = N.Num() == 0;
		Src.BuildSettings.bRecomputeTangents = true;
		Src.BuildSettings.bGenerateLightmapUVs = false;
		FMeshDescription* MD = Mesh->CreateMeshDescription(0);
		FStaticMeshAttributes Attr(*MD);
		Attr.Register();
		const FPolygonGroupID Group = MD->CreatePolygonGroup();
		Attr.GetPolygonGroupMaterialSlotNames()[Group] = FName("Surface");
		auto Positions = Attr.GetVertexPositions();
		auto Normals = Attr.GetVertexInstanceNormals();
		auto Colors = Attr.GetVertexInstanceColors();
		TArray<FVertexID> Ids;
		for (const FVector& P : V) { const FVertexID Id = MD->CreateVertex(); Positions[Id] = FVector3f(P); Ids.Add(Id); }
		for (int32 f = 0; f < FacesV.Num(); f++)
		{
			TArray<FVertexInstanceID> Tri;
			for (int32 k = 0; k < 3; k++)
			{
				const int32 Vi = FacesV[f][k], Ni = FacesN[f][k];
				if (!V.IsValidIndex(Vi)) break;
				const FVertexInstanceID VI = MD->CreateVertexInstance(Ids[Vi]);
				if (N.IsValidIndex(Ni)) Normals[VI] = FVector3f(N[Ni]);
				Colors[VI] = FVector4f(1.f, 1.f, 1.f, 1.f);
				Tri.Add(VI);
			}
			if (Tri.Num() == 3) MD->CreateTriangle(Group, Tri);
		}
		Mesh->CommitMeshDescription(0);
		Mesh->Build(true);
		FStaticMeshCompilingManager::Get().FinishCompilation({ Mesh });
		Mesh->PostEditChange();
		FAssetRegistryModule::AssetCreated(Mesh);
		SaveAssetObj(Mesh);
		return Mesh;
	}

	/** Mesh particles (IR meshEmitters): the sprite emitter's spawn/motion/colour, drawn through a mesh renderer. The size
	 *  is the mean particle size (the mesh renderer's static scale): random sizes and size over life are not kept. */
	UEdGraphPin& TrailInputPin(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type);

	void ConfigureMeshParticles(FNiagaraEmitterHandle& Handle, FVersionedNiagaraEmitterData* Data, const TSharedPtr<FJsonObject>& ME, const TSharedPtr<FJsonObject>& E, const FString& PackageDir, const FString& DestRoot)
	{
		const FString MeshId = ME->GetStringField(TEXT("mesh"));
		const double ScaleY = ME->HasField(TEXT("scaleY")) ? ME->GetNumberField(TEXT("scaleY")) : 1.0;
		FString Obj;
		if (!FFileHelper::LoadFileToString(Obj, *FPaths::Combine(PackageDir, TEXT("Meshes"), MeshId + TEXT(".obj")))) { UE_LOG(LogVfxImporter, Error, TEXT("   mesh %s.obj missing in the package"), *MeshId); return; }
		bool bLit = true; ME->TryGetBoolField(TEXT("lit"), bLit);
		UMaterial* Mat = GetOrCreateMeshParticleMaterial(DestRoot, bLit);
		UStaticMesh* Mesh = BuildObjMesh(DestRoot, FString::Printf(TEXT("SM_%s_%s"), *MeshId.Replace(TEXT("-"), TEXT("_")), *E->GetStringField(TEXT("name"))), Obj, ScaleY, Mat);
		if (!Mesh) { UE_LOG(LogVfxImporter, Error, TEXT("   mesh %s: no triangles"), *MeshId); return; }
		UNiagaraScript* Spawn = Data->SpawnScriptProps.Script;
		UNiagaraScriptSource* Src = Spawn ? Cast<UNiagaraScriptSource>(Spawn->GetLatestSource()) : nullptr;
		UNiagaraNodeOutput* Out = Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(ENiagaraScriptUsage::ParticleSpawnScript, Spawn->GetUsageId()) : nullptr;
		// Orientation: fixed = +Z (the mesh's up) along the direction; upright/tumble/velocity keep the mesh upright.
		FQuat Q = FQuat::Identity;
		const TArray<TSharedPtr<FJsonValue>>* Dir = nullptr;
		if (ME->GetStringField(TEXT("orientation")) == TEXT("fixed") && ME->TryGetArrayField(TEXT("direction"), Dir)) Q = FQuat::FindBetweenNormals(FVector::ZAxisVector, JsonVec3(Dir).GetSafeNormal());
		if (Out)
		{
			TArray<FNiagaraVariable> Vars;
			Vars.Add(FNiagaraVariable(FNiagaraTypeDefinition::GetVec3Def(), TEXT("Particles.Scale")));
			Vars.Add(FNiagaraVariable(FNiagaraTypeDefinition::GetQuatDef(), TEXT("Particles.MeshOrientation")));
			TArray<FString> Defaults;
			Defaults.Add(TEXT("1.0,1.0,1.0"));
			Defaults.Add(FString::Printf(TEXT("%f,%f,%f,%f"), Q.X, Q.Y, Q.Z, Q.W));
			UNiagaraNodeFunctionCall* Set = FNiagaraStackGraphUtilities::AddParameterModuleToStack(Vars, *Out, INDEX_NONE, Defaults);
			const double SMin = E->GetNumberField(TEXT("sizeCmMin")), SMax = E->GetNumberField(TEXT("sizeCmMax")), SMean = FMath::Max(0.001, (SMin + SMax) / 2.0);
			// Random size: a uniform Particles.Scale in [min, max] / mean (the renderer scale holds the mean). They were all
			// the mean size (feature grid 2026-10-30).
			if (Set && SMax > SMin * 1.01)
			{
				const auto F = FNiagaraTypeDefinition::GetFloatDef();
				UNiagaraNodeFunctionCall* Vec = nullptr, *Range = nullptr;
				if (UNiagaraScript* S = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/TypeConversions/VectorFromFloat.VectorFromFloat")))
					FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Set, TEXT("Particles.Scale"), FNiagaraTypeDefinition::GetVec3Def()), S, Vec);
				UNiagaraScript* R = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/UniformRange/UniformRangedFloat.UniformRangedFloat"));
				if (Vec && R) FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Vec, TEXT("Value"), F), R, Range);
				const bool bOk = Range && OverrideOnNode(Range, TEXT("Minimum"), F, FloatLit(SMin / SMean)) && OverrideOnNode(Range, TEXT("Maximum"), F, FloatLit(SMax / SMean));
				if (Vec) LogModule(Vec);
				if (!bOk) UE_LOG(LogVfxImporter, Warning, TEXT("   mesh random size not wired"));
			}
			// Tumble: the editor draws each mesh at its own random axis and angle (Particles.MeshOrientation was identity
			// for all of them).
			if (Set && ME->GetStringField(TEXT("orientation")) == TEXT("tumble"))
			{
				// Axis-angle (a unit quaternion): RandomQuaternion's raw output sheared the rocks into slivers.
				const auto F = FNiagaraTypeDefinition::GetFloatDef(), V3 = FNiagaraTypeDefinition::GetVec3Def();
				UNiagaraNodeFunctionCall* Rq = nullptr, *Axis = nullptr, *Angle = nullptr;
				if (UNiagaraScript* S = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/TypeConversions/MakeQuatFromAxisAngle.MakeQuatFromAxisAngle")))
					FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Set, TEXT("Particles.MeshOrientation"), FNiagaraTypeDefinition::GetQuatDef()), S, Rq);
				if (Rq)
				{
					LogModule(Rq);
					if (UNiagaraScript* RV = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/UniformRange/UniformRangedVector.UniformRangedVector")))
						FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Rq, TEXT("Axis"), V3), RV, Axis);
					if (UNiagaraScript* RF = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/UniformRange/UniformRangedFloat.UniformRangedFloat")))
						FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Rq, TEXT("AngleInDegrees"), F), RF, Angle);
					OverrideOnNode(Rq, TEXT("NormalizeAxis"), FNiagaraTypeDefinition::GetBoolDef(), TEXT("true"));
					const bool bAxis = Axis && OverrideOnNode(Axis, TEXT("Minimum"), V3, TEXT("-1.0,-1.0,-1.0")) && OverrideOnNode(Axis, TEXT("Maximum"), V3, TEXT("1.0,1.0,1.0"));
					const bool bAngle = Angle && OverrideOnNode(Angle, TEXT("Minimum"), F, TEXT("0.0")) && OverrideOnNode(Angle, TEXT("Maximum"), F, TEXT("360.0"));
					UE_LOG(LogVfxImporter, Display, TEXT("   mesh tumble: random axis %d, angle %d"), bAxis ? 1 : 0, bAngle ? 1 : 0);
				}
			}
		}
		for (UNiagaraRendererProperties* R : Data->GetRenderers()) if (R) R->SetIsEnabled(false);
		const double Size = (E->GetNumberField(TEXT("sizeCmMin")) + E->GetNumberField(TEXT("sizeCmMax"))) / 2.0 / 100.0 * (ME->HasField(TEXT("scale")) ? ME->GetNumberField(TEXT("scale")) : 1.0);
		const FVersionedNiagaraEmitter Inst = Handle.GetInstance();
		UNiagaraMeshRendererProperties* MeshR = NewObject<UNiagaraMeshRendererProperties>(Inst.Emitter, NAME_None, RF_Transactional);
		FNiagaraMeshRendererMeshProperties M;
		M.Mesh = Mesh;
		M.Scale = FVector(Size);
		MeshR->Meshes.Reset();
		MeshR->Meshes.Add(M);
		Inst.Emitter->AddRenderer(MeshR, Inst.Version);
		UE_LOG(LogVfxImporter, Display, TEXT("   mesh particles %s: %s x %.2f"), *E->GetStringField(TEXT("name")), *MeshId, Size);
	}

	UEdGraphPin& TrailInputPin(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type);

	bool StaticSheetCell(const TSharedPtr<FJsonObject>& Flip, int32& OutCell)
	{
		double Variant = 0.0, Start = 0.0;
		const bool bVariant = Flip->TryGetNumberField(TEXT("variantFrame"), Variant);
		if (!bVariant && Flip->GetNumberField(TEXT("fps")) > 0.0) return false;
		bool bRandom = false; Flip->TryGetBoolField(TEXT("randomStartFrame"), bRandom);
		if (bVariant && Variant >= 0.0) OutCell = (int32)Variant;
		else if (!bVariant && Flip->TryGetNumberField(TEXT("startFrame"), Start) && Start >= 0.0) OutCell = (int32)Start;
		else OutCell = (bVariant || bRandom) ? -1 : 0;
		return true;
	}

	/** Particles.SubImageIndex at spawn: the cell, or uniform [0, Frames) when Cell is -1. The static-cell SubUV base
	 *  material samples without blending, so the fraction never mixes two cells. */
	bool SetSpawnSubImage(FVersionedNiagaraEmitterData* Data, int32 Cell, int32 Frames)
	{
		UNiagaraScript* Spawn = Data->SpawnScriptProps.Script;
		UNiagaraScriptSource* Src = Spawn ? Cast<UNiagaraScriptSource>(Spawn->GetLatestSource()) : nullptr;
		UNiagaraNodeOutput* Out = Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(ENiagaraScriptUsage::ParticleSpawnScript, Spawn->GetUsageId()) : nullptr;
		if (!Out) return false;
		const auto F = FNiagaraTypeDefinition::GetFloatDef();
		TArray<FNiagaraVariable> Vars; Vars.Add(FNiagaraVariable(F, TEXT("Particles.SubImageIndex")));
		TArray<FString> Defaults; Defaults.Add(FloatLit(FMath::Max(0, Cell) + 0.01));
		auto* Set = FNiagaraStackGraphUtilities::AddParameterModuleToStack(Vars, *Out, INDEX_NONE, Defaults);
		if (!Set) return false;
		UE_LOG(LogVfxImporter, Display, TEXT("    static sheet cell %s of %d"), Cell < 0 ? TEXT("random") : *FString::FromInt(Cell), Frames);
		if (Cell >= 0) return true;
		UNiagaraScript* Range = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/UniformRange/UniformRangedFloat.UniformRangedFloat"));
		UNiagaraNodeFunctionCall* Dyn = nullptr;
		if (Range) FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Set, TEXT("Particles.SubImageIndex"), F), Range, Dyn);
		if (!Dyn) return false;
		const bool bMin = OverrideOnNode(Dyn, TEXT("Minimum"), F, TEXT("0.0"));
		const bool bMax = OverrideOnNode(Dyn, TEXT("Maximum"), F, FloatLit(Frames - 0.01));
		if (!bMin || !bMax) LogModule(Dyn);
		return bMin && bMax;
	}

	void ApplyForces(FVersionedNiagaraEmitterData* Data, const TSharedPtr<FJsonObject>& E)
	{
		const auto F = FNiagaraTypeDefinition::GetFloatDef();
		const auto V3 = FNiagaraTypeDefinition::GetVec3Def();
		const auto P3 = FNiagaraTypeDefinition::GetPositionDef();
		const TSharedPtr<FJsonObject>* O = nullptr;
		// Developer probe: -ProbeModule=<asset path> adds that module and logs its inputs and switches.
		FString ProbePath;
		if (FParse::Value(FCommandLine::Get(), TEXT("ProbeModule="), ProbePath))
			if (UNiagaraNodeFunctionCall* Probe = AddForceModule(Data, *ProbePath)) LogModule(Probe);
		// Bursts after the first: one more Spawn Burst Instantaneous each in the emitter update stack (capped).
		const TArray<TSharedPtr<FJsonValue>>* Bursts = nullptr;
		if (E->GetStringField(TEXT("suggestedTemplate")) == TEXT("SimpleSpriteBurst") && E->TryGetArrayField(TEXT("bursts"), Bursts) && Bursts->Num() > 1)
		{
			UNiagaraScript* EmUpdate = Data->EmitterUpdateScriptProps.Script;
			UNiagaraScriptSource* Src = EmUpdate ? Cast<UNiagaraScriptSource>(EmUpdate->GetLatestSource()) : nullptr;
			UNiagaraNodeOutput* Out = Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(ENiagaraScriptUsage::EmitterUpdateScript, EmUpdate->GetUsageId()) : nullptr;
			UNiagaraScript* BurstModule = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/Modules/Emitter/SpawnBurst_Instantaneous.SpawnBurst_Instantaneous"));
			const double First = (*Bursts)[0]->AsObject()->GetNumberField(TEXT("tick"));
			const int32 N = FMath::Min(Bursts->Num(), MaxExtraBursts + 1);
			for (int32 i = 1; Out && BurstModule && i < N; i++)
			{
				const auto Bo = (*Bursts)[i]->AsObject();
				if (UNiagaraNodeFunctionCall* Fn = FNiagaraStackGraphUtilities::AddScriptModuleToStack(BurstModule, *Out))
				{
					OverrideOnNode(Fn, TEXT("Spawn Count"), FNiagaraTypeDefinition::GetIntDef(), FString::FromInt((int32)Bo->GetNumberField(TEXT("count"))));
					OverrideOnNode(Fn, TEXT("Spawn Time"), FNiagaraTypeDefinition::GetFloatDef(), FloatLit((Bo->GetNumberField(TEXT("tick")) - First) / 60.0));
				}
			}
			if (Bursts->Num() > N) UE_LOG(LogVfxImporter, Warning, TEXT("    %d burst(s) beyond %d not exported"), Bursts->Num() - N, N);
		}
		// Static cells (variants sheets, fps 0): one fixed cell per particle instead of playback.
		int32 Cell = 0;
		if (E->TryGetObjectField(TEXT("flipbook"), O) && StaticSheetCell(*O, Cell))
		{
			const int32 Frames = (int32)((*O)->GetNumberField(TEXT("columns")) * (*O)->GetNumberField(TEXT("rows")));
			if (!SetSpawnSubImage(Data, Cell, Frames)) UE_LOG(LogVfxImporter, Warning, TEXT("    static sheet cell could not be set"));
		}
		// Flipbook playback: SubUV Animation (V2) in Infinite Loop mode at the sheet's frames per second, wrapping
		// (looping sheets) or holding the last frame; grid read from the sprite renderer's SubImage Size.
		else if (E->TryGetObjectField(TEXT("flipbook"), O) && (*O)->GetNumberField(TEXT("fps")) > 0.0)
			if (UNiagaraNodeFunctionCall* Fn = AddForceModule(Data, TEXT("/Niagara/Modules/Update/SubUV/V2/SubUVAnimation.SubUVAnimation")))
			{
				UNiagaraGraph* G = Cast<UNiagaraGraph>(Fn->GetGraph());
				const auto Sw = [&](const TCHAR* Pin, const TCHAR* V) {
					for (UEdGraphPin* P : Fn->Pins) if (P->Direction == EGPD_Input && P->PinName.ToString() == Pin) { Fn->Modify(); P->DefaultValue = V; UE_LOG(LogVfxImporter, Display, TEXT("    SubUVAnimation [switch %s] = %s"), Pin, V); return; }
					UE_LOG(LogVfxImporter, Warning, TEXT("    SubUVAnimation switch %s not found"), Pin);
				};
				Sw(TEXT("SubUV Animation Mode"), TEXT("NewEnumerator3")); // Infinite Loop
				Sw(TEXT("Playback Mode"), TEXT("NewEnumerator1"));       // Frames Per Second
				bool bLoop = false, bRandom = false;
				(*O)->TryGetBoolField(TEXT("loop"), bLoop); (*O)->TryGetBoolField(TEXT("randomStartFrame"), bRandom);
				Sw(TEXT("Loop Range Boundary"), bLoop ? TEXT("NewEnumerator1") : TEXT("NewEnumerator0")); // Wrap : Clamp
				if (bRandom) Sw(TEXT("Random Start Frame"), TEXT("true"));
				OverrideOnNode(Fn, TEXT("Frames Per Second"), FNiagaraTypeDefinition::GetIntDef(), FString::FromInt(FMath::Max(1, FMath::RoundToInt((*O)->GetNumberField(TEXT("fps"))))));
				(void)G;
			}
		// Size over life, exact: Scale Sprite Size (its default "Uniform Curve" mode) scales the birth size by a curve of
		// normalized age; the birth size itself is set by ApplyEmitterOverrides.
		const TArray<TSharedPtr<FJsonValue>>* SizeKeys = nullptr;
		if (E->TryGetArrayField(TEXT("sizeOverLife"), SizeKeys) && SizeKeys->Num() > 1)
			if (UNiagaraNodeFunctionCall* Fn = AddForceModule(Data, TEXT("/Niagara/Modules/Update/Size/ScaleSpriteSize.ScaleSpriteSize")))
			{
				const double SMid = FMath::Max(0.001, (E->GetNumberField(TEXT("sizeCmMin")) + E->GetNumberField(TEXT("sizeCmMax"))) / 2.0);
				const double Birth = FMath::Max(0.001, SampleKeys(SizeKeys, 0.0, TEXT("v"), SMid));
				// The module scales "Initial Sprite Size" (a fixed 50 cm by default, not the particle's birth size).
				const double Stretch = E->GetStringField(TEXT("alignment")) == TEXT("velocity") && E->HasField(TEXT("stretchRatio")) ? FMath::Max(1.0, E->GetNumberField(TEXT("stretchRatio"))) : 1.0;
				OverrideOnNode(Fn, TEXT("Initial Sprite Size"), FNiagaraTypeDefinition::GetVec2Def(), Vec2Lit(Birth, Birth * Stretch));
				const FNiagaraParameterHandle Handle = FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(FName(TEXT("Uniform Curve Sprite Scale"))), Fn);
				UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Fn, Handle, FNiagaraTypeDefinition(UNiagaraDataInterfaceCurve::StaticClass()), FGuid(), FGuid());
				if (Pin.LinkedTo.Num()) Pin.BreakAllPinLinks();
				UNiagaraDataInterface* DI = nullptr;
				FNiagaraStackGraphUtilities::SetDataInterfaceValueForFunctionInput(Pin, UNiagaraDataInterfaceCurve::StaticClass(), Handle.GetParameterHandleString().ToString(), DI);
				if (UNiagaraDataInterfaceCurve* Curve = Cast<UNiagaraDataInterfaceCurve>(DI))
				{
					Curve->Modify();
					Curve->Curve.Reset();
					for (const auto& K : *SizeKeys) { const auto Ko = K->AsObject(); Curve->Curve.AddKey(Ko->GetNumberField(TEXT("t")), Ko->GetNumberField(TEXT("v")) / Birth); }
					Curve->UpdateLUT();
					UE_LOG(LogVfxImporter, Display, TEXT("    ScaleSpriteSize: size curve over life (%d keys, relative to birth size %.1f cm)"), SizeKeys->Num(), Birth);
				}
			}
		if (E->TryGetObjectField(TEXT("noise"), O))
			if (UNiagaraNodeFunctionCall* Fn = AddForceModule(Data, TEXT("/Niagara/Modules/Update/Forces/CurlNoiseForce.CurlNoiseForce")))
			{
				OverrideOnNode(Fn, TEXT("Noise Strength"), F, FloatLit((*O)->GetNumberField(TEXT("amplitudeCmS2"))));
				// Our frequency is per metre; Niagara's Noise Frequency is per cm of world space.
				OverrideOnNode(Fn, TEXT("Noise Frequency"), F, FloatLit((*O)->GetNumberField(TEXT("frequency")) / 100.0));
			}
		if (E->TryGetObjectField(TEXT("attract"), O))
			if (UNiagaraNodeFunctionCall* Fn = AddForceModule(Data, TEXT("/Niagara/Modules/Update/Forces/PointAttractionForce.PointAttractionForce")))
			{
				DumpModuleGraph(Fn);
				// Our attraction pulls with the same strength at any distance: no falloff, a radius covering the effect.
				OverrideOnNode(Fn, TEXT("AttractionStrength"), F, FloatLit((*O)->GetNumberField(TEXT("strengthCmS2"))));
				// AttractorPosition is in simulation space and defaults to the owner position: keep that default for
				// a centre at the effect origin, else the IR origin-relative point transformed to simulation space.
				const FVector APos = JsonVec3(&(*O)->GetArrayField(TEXT("positionCm")));
				if (!APos.IsNearlyZero(1.0)) SetOwnerRelativePosition(Fn, TEXT("AttractorPosition"), APos);
				OverrideOnNode(Fn, TEXT("Attraction Radius"), F, FloatLit(100000.0));
				// Falloff on with exponent 0. With falloff off the pull grows with distance: Pulse's gather motes swung through the
				// centre every ~12.6 ticks (a spring of stiffness 900, sqrt 900 = 30 rad/s), past the kill radius, and showed up
				// as clumps far from the orb (motion diff: 19 frames up to 39% of the frame off -> 2 frames at 11%, 2026-11-02).
				OverrideOnNode(Fn, TEXT("Use Falloff"), FNiagaraTypeDefinition::GetBoolDef(), TEXT("true"));
				OverrideOnNode(Fn, TEXT("Falloff Exponent"), F, FloatLit(0.0));
				// Particles that reach the core die (a charge-up's motes vanish into it instead of overshooting).
				double Kill = 0.0;
				if ((*O)->TryGetNumberField(TEXT("killRadiusCm"), Kill) && Kill > 0.0)
				{
					OverrideOnNode(Fn, TEXT("Kill Within Radius"), FNiagaraTypeDefinition::GetBoolDef(), TEXT("true"));
					OverrideOnNode(Fn, TEXT("Kill Radius"), F, FloatLit(Kill));
				}
			}
		if (E->TryGetObjectField(TEXT("vortex"), O))
			if (UNiagaraNodeFunctionCall* Fn = AddForceModule(Data, TEXT("/Niagara/Modules/Update/Forces/VortexForce.VortexForce")))
			{
				OverrideOnNode(Fn, TEXT("Vortex Force Amount"), F, FloatLit((*O)->GetNumberField(TEXT("strengthCmS2"))));
				OverrideOnNode(Fn, TEXT("Vortex Axis"), V3, Vec3Lit(JsonVec3(&(*O)->GetArrayField(TEXT("axis")))));
				const FVector VPos = JsonVec3(&(*O)->GetArrayField(TEXT("positionCm")));
				if (!VPos.IsNearlyZero(1.0)) SetOwnerRelativePosition(Fn, TEXT("Vortex Origin"), VPos); // simulation space, like the attractor
				double Inward = 0.0;
				if ((*O)->TryGetNumberField(TEXT("inwardCmS2"), Inward) && Inward != 0.0) OverrideOnNode(Fn, TEXT("Origin Pull Amount"), F, FloatLit(Inward));
			}
		if (E->TryGetObjectField(TEXT("groundCollision"), O))
			if (UNiagaraNodeFunctionCall* Fn = AddForceModule(Data, TEXT("/Niagara/Modules/Collision/Collision.Collision")))
			{
				OverrideOnNode(Fn, TEXT("Restitution"), F, FloatLit((*O)->GetNumberField(TEXT("restitution"))));
			}
	}

	/** A float module input drawn per particle from [Min, Max]: the stock Random Range Float dynamic input (a literal
	 *  when Min == Max). */
	void SetRandomRange(UNiagaraGraph* Graph, const TCHAR* ModuleNameSubstring, const TCHAR* InputName, double Min, double Max)
	{
		if (FMath::IsNearlyEqual(Min, Max)) { OverrideLiteral(Graph, ModuleNameSubstring, InputName, FNiagaraTypeDefinition::GetFloatDef(), FloatLit(Min)); return; }
		UNiagaraNodeFunctionCall* Fn = nullptr;
		if (Graph) for (UEdGraphNode* Node : Graph->Nodes) if (auto* F = Cast<UNiagaraNodeFunctionCall>(Node)) if (F->GetFunctionName().Contains(ModuleNameSubstring)) { Fn = F; break; }
		UNiagaraScript* Range = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/UniformRange/V2/RandomRangeFloat.RandomRangeFloat"));
		if (!Fn || !Range) { OverrideLiteral(Graph, ModuleNameSubstring, InputName, FNiagaraTypeDefinition::GetFloatDef(), FloatLit((Min + Max) / 2.0)); return; }
		const FNiagaraParameterHandle Handle = FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(FName(InputName)), Fn);
		UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Fn, Handle, FNiagaraTypeDefinition::GetFloatDef(), FGuid(), FGuid());
		if (Pin.LinkedTo.Num()) Pin.BreakAllPinLinks();
		UNiagaraNodeFunctionCall* Dyn = nullptr;
		FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(Pin, Range, Dyn);
		if (!Dyn) { Pin.DefaultValue = FloatLit((Min + Max) / 2.0); return; }
		OverrideOnNode(Dyn, TEXT("Minimum"), FNiagaraTypeDefinition::GetFloatDef(), FloatLit(Min));
		OverrideOnNode(Dyn, TEXT("Maximum"), FNiagaraTypeDefinition::GetFloatDef(), FloatLit(Max));
	}

	/** SimpleSpriteBurst has no position, launch or force modules (its sprites would sit in a ball at the origin): adds
	 *  Shape Location and Add Velocity to the particle spawn stack and Gravity Force and Drag before the force solver. */
	void AddMotionModules(FVersionedNiagaraEmitterData* Data)
	{
		UNiagaraScript* Spawn = Data->SpawnScriptProps.Script;
		UNiagaraScriptSource* Src = Spawn ? Cast<UNiagaraScriptSource>(Spawn->GetLatestSource()) : nullptr;
		UNiagaraNodeOutput* Out = Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(ENiagaraScriptUsage::ParticleSpawnScript, Spawn->GetUsageId()) : nullptr;
		for (const TCHAR* Path : { TEXT("/Niagara/Modules/Spawn/Location/V2/ShapeLocation.ShapeLocation"), TEXT("/Niagara/Modules/Spawn/Velocity/AddVelocity.AddVelocity") })
		{
			UNiagaraScript* Module = LoadObject<UNiagaraScript>(nullptr, Path);
			UNiagaraNodeFunctionCall* Fn = Out && Module ? FNiagaraStackGraphUtilities::AddScriptModuleToStack(Module, *Out) : nullptr;
			UE_LOG(LogVfxImporter, Display, TEXT("    + spawn module %s"), Fn ? *Fn->GetFunctionName() : *(FString(TEXT("(failed) ")) + Path));
		}
		AddForceModule(Data, TEXT("/Niagara/Modules/Update/Forces/GravityForce.GravityForce"));
		AddForceModule(Data, TEXT("/Niagara/Modules/Update/Forces/Drag.Drag"));
	}

	/** Particle trails use ParticleColor directly; the baked-beam material also multiplies VertexColor, which is
	 *  not the trail's authored colour. Keep a separate material/cache name so existing beam assets are unchanged. */
	UMaterial* GetOrCreateParticleTrailMaterial(const FString& DestRoot, bool bAdditive, bool bTextured)
	{
		const FString Name = FString(bAdditive ? TEXT("M_VfxStudio_ParticleTrailAdd_Soft") : TEXT("M_VfxStudio_ParticleTrailTrans")) + (bTextured ? TEXT("_Tex") : TEXT(""));
		const FString PackagePath = DestRoot / TEXT("_Materials");
		if (UMaterial* Existing = LoadObject<UMaterial>(nullptr, *((PackagePath / Name) + TEXT(".") + Name))) return Existing;
		IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
		UMaterial* Mat = Cast<UMaterial>(AssetTools.CreateAsset(Name, PackagePath, UMaterial::StaticClass(), nullptr));
		if (!Mat) return nullptr;
		Mat->SetShadingModel(MSM_Unlit);
		Mat->BlendMode = bAdditive ? BLEND_Additive : BLEND_Translucent;
		Mat->TwoSided = true;
		Mat->bUsedWithNiagaraRibbons = true;
		UMaterialExpression* Pc = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionParticleColor::StaticClass(), -600, 0);
		UMaterialExpression* Rgb = Pc;
		UMaterialExpression* Alpha = Pc;
		FString RgbPin = TEXT("RGB"), AlphaPin = TEXT("A");
		if (bTextured)
		{
			auto* Tex = Cast<UMaterialExpressionTextureSampleParameter2D>(UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionTextureSampleParameter2D::StaticClass(), -600, 200));
			Tex->ParameterName = TEXT("Texture");
			Rgb = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), -300, 0);
			Alpha = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), -300, 200);
			UMaterialEditingLibrary::ConnectMaterialExpressions(Pc, TEXT("RGB"), Rgb, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Tex, TEXT("RGB"), Rgb, TEXT("B"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Pc, TEXT("A"), Alpha, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Tex, TEXT("A"), Alpha, TEXT("B"));
			RgbPin.Empty(); AlphaPin.Empty();
		}
		else if (bAdditive)
		{
			// The editor's untextured additive trail strip (RIBBON_FRAGMENT, softness 1): brightness across the width
			// 1 - smoothstep(0, 1, |v|), v = -1..1 edge to edge (ribbon UV.y 0..1). A flat full-width strip drew hard
			// two-tone bands where a narrow trail sits on a wider sheath (Orb, Bolt; 2026-10-29).
			UMaterialExpression* Uv = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionTextureCoordinate::StaticClass(), -1200, 300);
			auto* V = Cast<UMaterialExpressionComponentMask>(UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionComponentMask::StaticClass(), -1050, 300));
			V->R = false; V->G = true; V->B = false; V->A = false;
			auto* Centre = Cast<UMaterialExpressionConstantBiasScale>(UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionConstantBiasScale::StaticClass(), -900, 300));
			Centre->Bias = -0.5f; Centre->Scale = 2.0f; // (v - 0.5) * 2
			UMaterialExpression* AbsV = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionAbs::StaticClass(), -750, 300);
			auto* Smooth = Cast<UMaterialExpressionSmoothStep>(UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionSmoothStep::StaticClass(), -600, 300));
			Smooth->ConstMin = 0.0f; Smooth->ConstMax = 1.0f;
			UMaterialExpression* Soft = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionOneMinus::StaticClass(), -450, 300);
			UMaterialEditingLibrary::ConnectMaterialExpressions(Uv, TEXT(""), V, TEXT(""));
			UMaterialEditingLibrary::ConnectMaterialExpressions(V, TEXT(""), Centre, TEXT(""));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Centre, TEXT(""), AbsV, TEXT(""));
			UMaterialEditingLibrary::ConnectMaterialExpressions(AbsV, TEXT(""), Smooth, TEXT("Value"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Smooth, TEXT(""), Soft, TEXT(""));
			Alpha = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), -300, 200);
			UMaterialEditingLibrary::ConnectMaterialExpressions(Pc, TEXT("A"), Alpha, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Soft, TEXT(""), Alpha, TEXT("B"));
			AlphaPin.Empty();
		}
		if (bAdditive)
		{
			UMaterialExpression* Out = UMaterialEditingLibrary::CreateMaterialExpression(Mat, UMaterialExpressionMultiply::StaticClass(), 0, 0);
			UMaterialEditingLibrary::ConnectMaterialExpressions(Rgb, RgbPin, Out, TEXT("A"));
			UMaterialEditingLibrary::ConnectMaterialExpressions(Alpha, AlphaPin, Out, TEXT("B"));
			UMaterialEditingLibrary::ConnectMaterialProperty(Out, TEXT(""), MP_EmissiveColor);
		}
		else
		{
			UMaterialEditingLibrary::ConnectMaterialProperty(Rgb, RgbPin, MP_EmissiveColor);
			UMaterialEditingLibrary::ConnectMaterialProperty(Alpha, AlphaPin, MP_Opacity);
		}
		UMaterialEditingLibrary::RecompileMaterial(Mat);
		SaveAssetObj(Mat);
		return Mat;
	}

	UEdGraphPin& TrailInputPin(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type)
	{
		const auto Handle = FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(FName(Input)), Fn);
		UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Fn, Handle, Type, FGuid(), FGuid());
		if (Pin.LinkedTo.Num()) Pin.BreakAllPinLinks();
		return Pin;
	}

	UNiagaraNodeFunctionCall* TrailCurveInput(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type, const TCHAR* ScriptPath, const TCHAR* IndexParameter)
	{
		UNiagaraScript* Script = LoadObject<UNiagaraScript>(nullptr, ScriptPath);
		if (!Fn || !Script) return nullptr;
		UNiagaraNodeFunctionCall* Dyn = nullptr;
		FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Fn, Input, Type), Script, Dyn);
		if (Dyn)
		{
			const auto F = FNiagaraTypeDefinition::GetFloatDef();
			TSet<FNiagaraVariableBase> Known;
			const FNiagaraVariableBase Index(F, FName(IndexParameter));
			Known.Add(Index);
			FNiagaraStackGraphUtilities::SetLinkedParameterValueForFunctionInput(TrailInputPin(Dyn, TEXT("CurveIndex"), F), Index, Known);
		}
		return Dyn;
	}

	/** sourceTrack is in absolute effect ticks, sampled by system age even for delayed emitters. */
	bool SetSourceTrackCurve(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const TArray<TSharedPtr<FJsonValue>>& Track)
	{
		UNiagaraNodeFunctionCall* Dyn = TrailCurveInput(Fn, Input, FNiagaraTypeDefinition::GetVec3Def(), TEXT("/Niagara/DynamicInputs/ValueFromCurve/VectorFromCurve.VectorFromCurve"), TEXT("Engine.System.Age"));
		if (!Dyn) return false;
		UNiagaraDataInterface* DI = nullptr;
		FNiagaraStackGraphUtilities::SetDataInterfaceValueForFunctionInput(TrailInputPin(Dyn, TEXT("VectorCurve"), FNiagaraTypeDefinition(UNiagaraDataInterfaceVectorCurve::StaticClass())), UNiagaraDataInterfaceVectorCurve::StaticClass(), TEXT("TrailSourceTrack"), DI);
		auto* Curve = Cast<UNiagaraDataInterfaceVectorCurve>(DI);
		if (!Curve) return false;
		Curve->Modify(); Curve->XCurve.Reset(); Curve->YCurve.Reset(); Curve->ZCurve.Reset();
		for (const auto& V : Track)
		{
			const auto& Pair = V->AsArray();
			if (Pair.Num() != 2) continue;
			const float Time = (float)(Pair[0]->AsNumber() / 60.0);
			const FVector Pos = JsonVec3(&Pair[1]->AsArray());
			Curve->XCurve.SetKeyInterpMode(Curve->XCurve.AddKey(Time, Pos.X), RCIM_Linear);
			Curve->YCurve.SetKeyInterpMode(Curve->YCurve.AddKey(Time, Pos.Y), RCIM_Linear);
			Curve->ZCurve.SetKeyInterpMode(Curve->ZCurve.AddKey(Time, Pos.Z), RCIM_Linear);
		}
		Curve->UpdateLUT();
		return true;
	}

	/** Attached sprites and lights both follow absolute effect-time tracks in component-local centimetres. */
	bool ApplyPositionTrack(FVersionedNiagaraEmitterData* Data, const TArray<TSharedPtr<FJsonValue>>& Track)
	{
		Data->bLocalSpace = true;
		UNiagaraScript* Update = Data->UpdateScriptProps.Script;
		UNiagaraScriptSource* Src = Update ? Cast<UNiagaraScriptSource>(Update->GetLatestSource()) : nullptr;
		UNiagaraNodeOutput* Out = Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(ENiagaraScriptUsage::ParticleUpdateScript, Update->GetUsageId()) : nullptr;
		UNiagaraScript* Convert = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/DynamicInputs/Transforms/ConvertVectorToPosition.ConvertVectorToPosition"));
		if (!Out || !Convert) return false;
		const auto P3 = FNiagaraTypeDefinition::GetPositionDef();
		TArray<FNiagaraVariable> Vars; Vars.Add(FNiagaraVariable(P3, TEXT("Particles.Position")));
		TArray<FString> Defaults; Defaults.Add(TEXT("0.0,0.0,0.0"));
		auto* Set = FNiagaraStackGraphUtilities::AddParameterModuleToStack(Vars, *Out, INDEX_NONE, Defaults);
		UNiagaraNodeFunctionCall* Dyn = nullptr;
		if (Set) FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(TrailInputPin(Set, TEXT("Particles.Position"), P3), Convert, Dyn);
		return Dyn && SetSourceTrackCurve(Dyn, TEXT("Input Position"), Track);
	}

	/** Trail points sample only at birth; old points stay where they were emitted. */
	bool SetTrailSourceTrack(UNiagaraGraph* Graph, const TArray<TSharedPtr<FJsonValue>>& Track, bool bPoint = true)
	{
		UNiagaraNodeFunctionCall* Shape = nullptr;
		if (Graph) for (UEdGraphNode* N : Graph->Nodes) if (auto* Fn = Cast<UNiagaraNodeFunctionCall>(N)) if (Fn->GetFunctionName().Contains(TEXT("ShapeLocation"))) { Shape = Fn; break; }
		SetStaticSwitch(Graph, TEXT("ShapeLocation"), TEXT("Offset Mode"), TEXT("NewEnumerator0"));
		if (bPoint) OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Sphere Radius"), FNiagaraTypeDefinition::GetFloatDef(), TEXT("0.0"));
		return SetSourceTrackCurve(Shape, TEXT("Offset"), Track);
	}

	/** Sprite heads need their own track, independently of any trail renderer. Stationary attached point particles
	 *  ride the anchor in local space; moving-source shed particles sample the spawn offset only. */
	void ApplySpriteSourceTrack(FVersionedNiagaraEmitterData* Data, const TSharedPtr<FJsonObject>& E)
	{
		const TArray<TSharedPtr<FJsonValue>>* Track = nullptr;
		if (!E->TryGetArrayField(TEXT("sourceTrack"), Track) || Track->Num() == 0) return;
		UNiagaraScript* Spawn = Data->SpawnScriptProps.Script;
		UNiagaraScriptSource* Src = Spawn ? Cast<UNiagaraScriptSource>(Spawn->GetLatestSource()) : nullptr;
		const bool bPoint = E->GetObjectField(TEXT("shape"))->GetStringField(TEXT("kind")) == TEXT("point");
		const bool bSpawn = SetTrailSourceTrack(Src ? Src->NodeGraph : nullptr, *Track, bPoint);
		bool bAttached = false; E->TryGetBoolField(TEXT("attachToSource"), bAttached);
		if (!bSpawn) UE_LOG(LogVfxImporter, Warning, TEXT("   sprite source track could not be set: %s"), *E->GetStringField(TEXT("name")));
		if (!bAttached) return;
		// Same rider condition as the Godot exporter: these heads have no independent motion to preserve.
		if (!bPoint || E->GetNumberField(TEXT("speedCmSMax")) != 0.0 || !JsonVec3(&E->GetArrayField(TEXT("acceleration"))).IsNearlyZero()
			|| E->HasField(TEXT("noise")) || E->HasField(TEXT("attract")) || E->HasField(TEXT("vortex")))
		{
			UE_LOG(LogVfxImporter, Warning, TEXT("   attached sprite with independent motion exports its spawn track only: %s"), *E->GetStringField(TEXT("name")));
			return;
		}
		SetStaticSwitch(Src ? Src->NodeGraph : nullptr, TEXT("EmitterState"), TEXT("Inactive Response"), TEXT("NewEnumerator0")); // Complete: the burst window is shorter than the rider's life.
		const bool bUpdate = ApplyPositionTrack(Data, *Track);
		if (!bUpdate) UE_LOG(LogVfxImporter, Warning, TEXT("   attached sprite update track could not be set: %s"), *E->GetStringField(TEXT("name")));
	}

	/** One ribbon represents one head. Independent spark trails need per-head ribbon IDs/event spawning and are
	 *  intentionally skipped rather than joining many particles into one erroneous ribbon. */
	bool ParticleTrailWindow(const TSharedPtr<FJsonObject>& Trail, int32& Start, int32& End)
	{
		const TSharedPtr<FJsonObject>* E = nullptr;
		if (!Trail.IsValid() || !Trail->TryGetObjectField(TEXT("emitter"), E)) return false;
		const TArray<TSharedPtr<FJsonValue>>* Track = nullptr;
		if (!(*E)->TryGetArrayField(TEXT("sourceTrack"), Track) || Track->Num() < 2) return false;
		bool bAttached = false; (*E)->TryGetBoolField(TEXT("attachToSource"), bAttached);
		const TArray<TSharedPtr<FJsonValue>>* Bursts = nullptr;
		double Count = 0.0; Start = (int32)(*Track)[0]->AsArray()[0]->AsNumber();
		if ((*E)->TryGetArrayField(TEXT("bursts"), Bursts)) for (const auto& B : *Bursts)
		{
			const auto O = B->AsObject();
			if (O->GetNumberField(TEXT("count")) <= 0.0) continue;
			if (Count == 0.0) Start = (int32)O->GetNumberField(TEXT("tick"));
			Count += O->GetNumberField(TEXT("count"));
		}
		if (Count > 1.0 || (!bAttached && Count != 1.0)) return false;
		const TArray<TSharedPtr<FJsonValue>>* Rate = nullptr;
		if (!bAttached && (*E)->TryGetArrayField(TEXT("rateOverTime"), Rate)) for (const auto& R : *Rate)
			if (R->AsArray().Num() == 2 && R->AsArray()[1]->AsNumber() > 0.0) return false;
		End = FMath::Min(GDocTicks, Start + FMath::Max(1, FMath::CeilToInt((*E)->GetNumberField(TEXT("lifetimeSecMax")) * 60.0)));
		return End > Start && Trail->GetNumberField(TEXT("lifetimeSec")) > 0.0;
	}

	bool SetTrailWidthCurve(FVersionedNiagaraEmitterData* Data, const TArray<TSharedPtr<FJsonValue>>& Keys)
	{
		bool bOk = true;
		for (UNiagaraScript* Script : { Data->SpawnScriptProps.Script.Get(), Data->UpdateScriptProps.Script.Get() })
		{
			UNiagaraScriptSource* Src = Script ? Cast<UNiagaraScriptSource>(Script->GetLatestSource()) : nullptr;
			const auto Usage = Script == Data->SpawnScriptProps.Script ? ENiagaraScriptUsage::ParticleSpawnScript : ENiagaraScriptUsage::ParticleUpdateScript;
			UNiagaraNodeOutput* Out = Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(Usage, Script->GetUsageId()) : nullptr;
			if (!Out) { bOk = false; continue; }
			TArray<FNiagaraVariable> Vars; Vars.Add(FNiagaraVariable(FNiagaraTypeDefinition::GetFloatDef(), TEXT("Particles.RibbonWidth")));
			TArray<FString> Defaults; Defaults.Add(TEXT("1.0"));
			auto* Set = FNiagaraStackGraphUtilities::AddParameterModuleToStack(Vars, *Out, INDEX_NONE, Defaults);
			auto* Dyn = TrailCurveInput(Set, TEXT("Particles.RibbonWidth"), FNiagaraTypeDefinition::GetFloatDef(), TEXT("/Niagara/DynamicInputs/ValueFromCurve/FloatFromCurve.FloatFromCurve"), TEXT("Particles.NormalizedAge"));
			if (!Dyn) { bOk = false; continue; }
			UNiagaraDataInterface* DI = nullptr;
			FNiagaraStackGraphUtilities::SetDataInterfaceValueForFunctionInput(TrailInputPin(Dyn, TEXT("FloatCurve"), FNiagaraTypeDefinition(UNiagaraDataInterfaceCurve::StaticClass())), UNiagaraDataInterfaceCurve::StaticClass(), TEXT("TrailWidth"), DI);
			auto* Curve = Cast<UNiagaraDataInterfaceCurve>(DI);
			if (!Curve) { bOk = false; continue; }
			Curve->Modify(); Curve->Curve.Reset();
			for (const auto& K : Keys) { const auto O = K->AsObject(); Curve->Curve.SetKeyInterpMode(Curve->Curve.AddKey(O->GetNumberField(TEXT("t")), O->GetNumberField(TEXT("v"))), RCIM_Linear); }
			Curve->UpdateLUT();
		}
		return bOk;
	}

	void BuildParticleTrailEmitter(FNiagaraEmitterHandle& Handle, FVersionedNiagaraEmitterData* Data, const TSharedPtr<FJsonObject>& Trail, const FString& DestRoot, const TMap<FString, UTexture2D*>& Textures)
	{
		int32 Start = 0, End = 0;
		if (!ParticleTrailWindow(Trail, Start, End)) return;
		const auto E = Trail->GetObjectField(TEXT("emitter"));
		const auto F = FNiagaraTypeDefinition::GetFloatDef();
		UNiagaraScriptSource* Src = Data->SpawnScriptProps.Script ? Cast<UNiagaraScriptSource>(Data->SpawnScriptProps.Script->GetLatestSource()) : nullptr;
		UNiagaraGraph* Graph = Src ? Src->NodeGraph : nullptr;
		const double Life = Trail->GetNumberField(TEXT("lifetimeSec"));
		// Fixed 60 Hz sampling prioritizes a smooth projectile tail. maxPoints is not a hard Niagara cap here:
		// the live point count is approximately Rate * Life, with lifetime providing the rolling point budget.
		const double Rate = 60.0;
		OverrideLiteral(Graph, TEXT("SpawnRate"), TEXT("SpawnRate"), F, FloatLit(Rate));
		SetEmitterWindow(Graph, Start, End);
		// Let existing points finish their lifetime after spawning stops (do not kill the entire tail at head death).
		SetStaticSwitch(Graph, TEXT("EmitterState"), TEXT("Inactive Response"), TEXT("NewEnumerator0")); // Complete
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Mode"), TEXT("NewEnumerator1"));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Min"), F, FloatLit(Life));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Max"), F, FloatLit(Life));
		OverrideLiteral(Graph, TEXT("AddVelocity"), TEXT("Velocity Speed"), F, TEXT("0.0"));
		OverrideLiteral(Graph, TEXT("AddVelocity"), TEXT("Velocity"), FNiagaraTypeDefinition::GetVec3Def(), Vec3Lit(FVector::ZeroVector));
		OverrideLiteral(Graph, TEXT("GravityForce"), TEXT("Gravity"), FNiagaraTypeDefinition::GetVec3Def(), Vec3Lit(FVector::ZeroVector));
		OverrideLiteral(Graph, TEXT("Drag"), TEXT("Drag"), F, TEXT("0.0"));
		const bool bSource = SetTrailSourceTrack(Graph, E->GetArrayField(TEXT("sourceTrack")));
		double Emission = 0.0; Trail->TryGetNumberField(TEXT("emission"), Emission);
		const float Gain = (float)(1.0 + FMath::Max(0.0, Emission));
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Color Mode"), TEXT("NewEnumerator1")); // Direct Set
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Color"), FNiagaraTypeDefinition::GetColorDef(), ColorLit(FLinearColor(Gain, Gain, Gain, 1.0f)));

		const TArray<TSharedPtr<FJsonValue>>* Width = nullptr; Trail->TryGetArrayField(TEXT("widthOverTrail"), Width);
		const TArray<TSharedPtr<FJsonValue>>* Color = nullptr; Trail->TryGetArrayField(TEXT("colorOverTrail"), Color);
		const TArray<TSharedPtr<FJsonValue>>* Opacity = nullptr; Trail->TryGetArrayField(TEXT("opacityOverTrail"), Opacity);
		// The IR curves already carry endFade (the editor smoothsteps the old tail only; the live head stays full width).
		// Multiplying a second fade over both ends here made the head a point and double-faded the tail (2026-10-17).
		TArray<double> Times = { 0.0, 1.0 };
		for (const auto* Keys : { Width, Color, Opacity }) if (Keys) for (const auto& K : *Keys) Times.AddUnique(1.0 - FMath::Clamp(K->AsObject()->GetNumberField(TEXT("t")), 0.0, 1.0));
		Times.Sort();
		TArray<TSharedPtr<FJsonValue>> WidthKeys, ColorKeys, AlphaKeys;
		for (double Age : Times)
		{
			const double T = 1.0 - Age; // IR: oldest tail=0, live head=1; Niagara: newborn age=0.
			auto W = MakeShared<FJsonObject>(); W->SetNumberField(TEXT("t"), Age); W->SetNumberField(TEXT("v"), Trail->GetNumberField(TEXT("widthCm")) * SampleKeys(Width, T, TEXT("v"), 1.0)); WidthKeys.Add(MakeShared<FJsonValueObject>(W));
			auto A = MakeShared<FJsonObject>(); A->SetNumberField(TEXT("t"), Age); A->SetNumberField(TEXT("v"), SampleKeys(Opacity, T, TEXT("v"), 1.0)); AlphaKeys.Add(MakeShared<FJsonValueObject>(A));
			auto C = MakeShared<FJsonObject>(); C->SetNumberField(TEXT("t"), Age);
			for (const TCHAR* Channel : { TEXT("r"), TEXT("g"), TEXT("b"), TEXT("a") }) C->SetNumberField(Channel, SampleKeys(Color, T, Channel, 1.0));
			ColorKeys.Add(MakeShared<FJsonValueObject>(C));
		}
		const bool bColor = SetColorOverLifeCurve(Graph, &ColorKeys, &AlphaKeys);
		if (!bColor) SetScaleAlphaCurve(Graph, &AlphaKeys);
		const bool bWidth = SetTrailWidthCurve(Data, WidthKeys);
		for (UNiagaraRendererProperties* R : Data->GetRenderers()) if (R) R->SetIsEnabled(false);
		// Materials FIRST: creating/saving one can run a garbage collection, which freed a renderer that was already
		// NewObject'ed but not yet added (nothing referenced it) -> AddRenderer read freed memory (crash 0x3f0 in
		// RebuildRendererBindings, 2026-10-17). The renderer is created and added with no save in between.
		FString TexFile; Trail->TryGetStringField(TEXT("textureFile"), TexFile);
		UTexture2D* const* Tex = Textures.Find(TexFile);
		const bool bAdditive = Trail->GetStringField(TEXT("blend")) == TEXT("additive");
		UMaterial* Mat = GetOrCreateParticleTrailMaterial(DestRoot, bAdditive, Tex && *Tex);
		UMaterialInterface* TrailMat = Mat;
		if (Mat && Tex && *Tex) TrailMat = GetOrCreateTextureMaterial(DestRoot, Mat, *Tex, bAdditive ? TEXT("TrailAdd") : TEXT("TrailTrans"));
		const auto Inst = Handle.GetInstance();
		auto* Ribbon = NewObject<UNiagaraRibbonRendererProperties>(Inst.Emitter, NAME_None, RF_Transactional);
		Ribbon->FacingMode = ENiagaraRibbonFacingMode::Screen;
		Ribbon->Shape = ENiagaraRibbonShapeMode::Plane;
		Ribbon->MaxNumRibbons = 1;
		Ribbon->bLinkOrderUseUniqueID = true;
		Ribbon->Material = TrailMat;
		Inst.Emitter->AddRenderer(Ribbon, Inst.Version);
		UE_LOG(LogVfxImporter, Display, TEXT("   particle trail %s_Trail: ticks %d-%d, %.1f points/s, lifetime %.3fs, width %.2fcm"), *Trail->GetStringField(TEXT("name")), Start, End, Rate, Life, Trail->GetNumberField(TEXT("widthCm")));
		if (!bSource || !bColor || !bWidth || !Ribbon->Material) UE_LOG(LogVfxImporter, Warning, TEXT("   trail setup incomplete: source=%d color=%d width=%d material=%d"), bSource, bColor, bWidth, Ribbon->Material ? 1 : 0);
	}

	/** Applies the module-input overrides shared by every emitter, then the template-specific ones. Shape/AddVelocity
	 *  are skipped (module not found, logged) rather than guessed when a template lacks them. */
	void ApplyEmitterOverrides(UNiagaraGraph* Graph, const TSharedPtr<FJsonObject>& E, const FString& Template)
	{
		const auto F = FNiagaraTypeDefinition::GetFloatDef();
		const auto V2 = FNiagaraTypeDefinition::GetVec2Def();
		const auto V3 = FNiagaraTypeDefinition::GetVec3Def();
		const auto Col = FNiagaraTypeDefinition::GetColorDef();

		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Color Mode"), TEXT("NewEnumerator1")); // Direct Set
		// SimpleSpriteBurst uses Uniform (the singular input), not Random Uniform (Min/Max).
		// Select the mode that actually reads the exported range instead of inheriting template defaults.
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Sprite Size Mode"), TEXT("NewEnumerator1")); // Random Uniform
		SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Mode"), TEXT("NewEnumerator1")); // Random: reads Min/Max (SimpleSpriteBurst ships Direct Set)
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Min"), F, FloatLit(E->GetNumberField(TEXT("lifetimeSecMin"))));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Lifetime Max"), F, FloatLit(E->GetNumberField(TEXT("lifetimeSecMax"))));
		// Size over life: no stock size-curve module, so use the life-average size (flames grow x3.7; the birth size alone
		// draws them far too small). sizeOverLife values are absolute cm around the min/max midpoint.
		const double SMin = E->GetNumberField(TEXT("sizeCmMin")), SMax = E->GetNumberField(TEXT("sizeCmMax")), SMid = FMath::Max(0.001, (SMin + SMax) / 2.0);
		const TArray<TSharedPtr<FJsonValue>>* SizeKeys = nullptr; E->TryGetArrayField(TEXT("sizeOverLife"), SizeKeys);
		// With a size curve (Scale Sprite Size, added in ApplyForces) particles are born at the curve's first value;
		// without one, the life-average size.
		const double SizeScale = (SizeKeys && SizeKeys->Num() > 1 ? SampleKeys(SizeKeys, 0.0, TEXT("v"), SMid) : AverageKeys(SizeKeys, SMid)) / SMid;
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Sprite Size Min"), V2, Vec2Lit(SMin * SizeScale, SMin * SizeScale));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Sprite Size Max"), V2, Vec2Lit(SMax * SizeScale, SMax * SizeScale));
		// Random Uniform reads the scalar range instead of the Vector2 pair above.
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Uniform Sprite Size Min"), F, FloatLit(SMin * SizeScale));
		OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Uniform Sprite Size Max"), F, FloatLit(SMax * SizeScale));
		// Velocity-stretched sprites (sparks, rain): a velocity-aligned sprite's Y runs along the motion, so a random
		// non-uniform size (width, width x stretch) draws the streak.
		const double Stretch = E->HasField(TEXT("stretchRatio")) ? E->GetNumberField(TEXT("stretchRatio")) : 1.0;
		if (Stretch > 1.05 && E->GetStringField(TEXT("alignment")) == TEXT("velocity"))
		{
			SetStaticSwitch(Graph, TEXT("InitializeParticle"), TEXT("Sprite Size Mode"), TEXT("NewEnumerator2")); // Random Non-Uniform
			OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Sprite Size Min"), V2, Vec2Lit(SMin * SizeScale, SMin * SizeScale * Stretch));
			OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Sprite Size Max"), V2, Vec2Lit(SMax * SizeScale, SMax * SizeScale * Stretch));
		}

		// Colour over life: no stock colour-curve module, so use the colour averaged over the visible first 60 % of life
		// (keeps the white-hot start and the orange body; a single mid-life sample multiplied into an already orange flame
		// texture reads deep red). Averaged in linear space. Opacity over life is exact: the template's Scale Alpha curve.
		const TArray<TSharedPtr<FJsonValue>>* ColorKeys = nullptr; E->TryGetArrayField(TEXT("colorOverLife"), ColorKeys);
		FLinearColor Body(0, 0, 0, 1);
		{
			const int32 N = 12;
			for (int32 i = 0; i <= N; i++)
			{
				const double T = 0.6 * i / N;
				Body += FLinearColor(FColor(
					(uint8)FMath::Clamp(SampleKeys(ColorKeys, T, TEXT("r"), 1.0) * 255.0, 0.0, 255.0),
					(uint8)FMath::Clamp(SampleKeys(ColorKeys, T, TEXT("g"), 1.0) * 255.0, 0.0, 255.0),
					(uint8)FMath::Clamp(SampleKeys(ColorKeys, T, TEXT("b"), 1.0) * 255.0, 0.0, 255.0)));
			}
			Body.R /= (N + 1); Body.G /= (N + 1); Body.B /= (N + 1);
		}
		const TArray<TSharedPtr<FJsonValue>>* OpacityKeys = nullptr;
		E->TryGetArrayField(TEXT("opacityOverLife"), OpacityKeys);
		// Exact colour + opacity over life when Scale Color takes a colour curve (it multiplies the birth colour, so the
		// birth colour becomes white with HDR emission gain); otherwise the averaged body colour and exact opacity curve.
		double Emission = 0.0; E->TryGetNumberField(TEXT("emission"), Emission);
		const float Gain = (float)(1.0 + FMath::Max(0.0, Emission));
		if (SetColorOverLifeCurve(Graph, ColorKeys, OpacityKeys)) OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Color"), Col, ColorLit(FLinearColor(Gain, Gain, Gain, 1.0f)));
		else
		{
			OverrideLiteral(Graph, TEXT("InitializeParticle"), TEXT("Color"), Col, ColorLit(FLinearColor(Body.R * Gain, Body.G * Gain, Body.B * Gain, 1.0f)));
			if (OpacityKeys) SetScaleAlphaCurve(Graph, OpacityKeys);
		}

		if (Template == TEXT("Fountain"))
		{
			// Peak of the sparse rateOverTime step track (one constant SpawnRate; full time-track is out of scope).
			double PeakRate = 0.0;
			const TArray<TSharedPtr<FJsonValue>>* Rate = nullptr;
			if (E->TryGetArrayField(TEXT("rateOverTime"), Rate)) for (const auto& Entry : *Rate) { const auto& Pair = Entry->AsArray(); if (Pair.Num() == 2) PeakRate = FMath::Max(PeakRate, Pair[1]->AsNumber()); }
			OverrideLiteral(Graph, TEXT("SpawnRate"), TEXT("SpawnRate"), F, FloatLit(PeakRate));
			// Spawn only inside the rate window (first tick with a rate .. the tick it drops to 0 for good).
			int32 WStart = -1, WEnd = GDocTicks;
			if (Rate) for (const auto& Entry : *Rate)
			{
				const auto& Pair = Entry->AsArray();
				if (Pair.Num() != 2) continue;
				const int32 Tick = (int32)Pair[0]->AsNumber();
				if (Pair[1]->AsNumber() > 0.0) { if (WStart < 0) WStart = Tick; WEnd = GDocTicks; }
				else if (WStart >= 0) WEnd = Tick;
			}
			if (WStart >= 0) SetEmitterWindow(Graph, WStart, WEnd);

		}
		else if (Template == TEXT("SimpleSpriteBurst"))
		{
			const TArray<TSharedPtr<FJsonValue>>* Bursts = nullptr;
			if (E->TryGetArrayField(TEXT("bursts"), Bursts) && Bursts->Num() > 0)
			{
				// The emitter plays once from its first burst to just after its last; each burst's time is relative to
				// that start. The first burst uses the template's module, the others are added in ApplyForces.
				const auto B0 = (*Bursts)[0]->AsObject();
				const int32 First = (int32)B0->GetNumberField(TEXT("tick")), Last = (int32)(*Bursts)[Bursts->Num() - 1]->AsObject()->GetNumberField(TEXT("tick"));
				OverrideLiteral(Graph, TEXT("SpawnBurst_Instantaneous"), TEXT("Spawn Count"), FNiagaraTypeDefinition::GetIntDef(), FString::FromInt((int32)B0->GetNumberField(TEXT("count"))));
				OverrideLiteral(Graph, TEXT("SpawnBurst_Instantaneous"), TEXT("Spawn Time"), F, TEXT("0.0"));
				SetEmitterWindow(Graph, First, Last + 2);
			}
		}
		// Motion for both spawning templates (SimpleSpriteBurst gets these modules from AddMotionModules).
		if (Template == TEXT("Fountain") || Template == TEXT("SimpleSpriteBurst"))
		{
			const TArray<TSharedPtr<FJsonValue>>* Accel = nullptr;
			E->TryGetArrayField(TEXT("acceleration"), Accel);
			OverrideLiteral(Graph, TEXT("GravityForce"), TEXT("Gravity"), V3, Vec3Lit(JsonVec3(Accel)));
			OverrideLiteral(Graph, TEXT("Drag"), TEXT("Drag"), F, FloatLit(E->GetNumberField(TEXT("drag"))));

			// Spawn origin relative to the effect origin (the floor point under Source): without it every emitter starts on
			// the floor instead of at the nozzle / Source height.
			const TArray<TSharedPtr<FJsonValue>>* Pos = nullptr;
			if (E->TryGetArrayField(TEXT("position"), Pos) && !JsonVec3(Pos).IsNearlyZero())
			{
				SetStaticSwitch(Graph, TEXT("ShapeLocation"), TEXT("Offset Mode"), TEXT("NewEnumerator0")); // Default (the template ships None)
				OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Offset"), V3, Vec3Lit(JsonVec3(Pos)));
			}
			const TSharedPtr<FJsonObject>* ShapeObj = nullptr;
			if (E->TryGetObjectField(TEXT("shape"), ShapeObj))
			{
				const FString Kind = (*ShapeObj)->GetStringField(TEXT("kind"));
				// Shape Location's primitive (/Niagara/Enums/Location/ENiagara_LocationShapes, read from the asset): Sphere 0,
				// Cylinder 1, Box/Plane 2, Torus 3, Ring/Disc 4, Cone 5. Templates ship Sphere, so a box only set Box Size and
				// drew one blob, a disc filled a ball (feature grid, 2026-10-29).
				if (Kind == TEXT("box")) SetStaticSwitch(Graph, TEXT("ShapeLocation"), TEXT("Shape Primitive"), TEXT("NewEnumerator2"));
				else if (Kind == TEXT("disc")) SetStaticSwitch(Graph, TEXT("ShapeLocation"), TEXT("Shape Primitive"), TEXT("NewEnumerator4"));
				else SetStaticSwitch(Graph, TEXT("ShapeLocation"), TEXT("Shape Primitive"), TEXT("NewEnumerator0"));
				if (Kind == TEXT("disc"))
				{
					OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Ring Radius"), F, FloatLit((*ShapeObj)->GetNumberField(TEXT("radiusCm"))));
					OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Disc Coverage"), F, TEXT("1.0"));
				}
				if (Kind == TEXT("sphere")) OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Sphere Radius"), F, FloatLit((*ShapeObj)->GetNumberField(TEXT("radiusCm"))));
				else if (Kind == TEXT("cone"))
				{
					// A cone spreads the launch DIRECTIONS (Add Velocity in cone mode) from a small sphere of positions.
					OverrideLiteral(Graph, TEXT("AddVelocity"), TEXT("Cone Angle"), F, FloatLit((*ShapeObj)->GetNumberField(TEXT("angleDeg"))));
					double R = 0.0; (*ShapeObj)->TryGetNumberField(TEXT("radiusCm"), R);
					OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Sphere Radius"), F, FloatLit(R));
				}
				// Box Size is the full size; the IR carries half extents.
				else if (Kind == TEXT("box")) { const auto* Ext = &(*ShapeObj)->GetArrayField(TEXT("extentsCm")); OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Box Size"), V3, Vec3Lit(JsonVec3(Ext) * 2.0)); }
				else if (Kind == TEXT("point"))
				{
					// A point launches straight along its axis in the editor: no cone (the template's spread fanned it out).
					OverrideLiteral(Graph, TEXT("ShapeLocation"), TEXT("Sphere Radius"), F, TEXT("0.0"));
					OverrideLiteral(Graph, TEXT("AddVelocity"), TEXT("Cone Angle"), F, TEXT("0.0"));
				}
			}
			const double SpeedAvg = (E->GetNumberField(TEXT("speedCmSMin")) + E->GetNumberField(TEXT("speedCmSMax"))) / 2.0;
			SetRandomRange(Graph, TEXT("AddVelocity"), TEXT("Velocity Speed"), E->GetNumberField(TEXT("speedCmSMin")), E->GetNumberField(TEXT("speedCmSMax")));
			const TArray<TSharedPtr<FJsonValue>>* Dir = nullptr;
			if (E->TryGetArrayField(TEXT("direction"), Dir)) OverrideLiteral(Graph, TEXT("AddVelocity"), TEXT("Cone Axis"), V3, Vec3Lit(JsonVec3(Dir)));
			// Add Velocity in its cone mode reads Velocity Speed / Cone Axis / Cone Angle; the Velocity vector is set too in
			// case a template runs it in linear mode.
			SetStaticSwitch(Graph, TEXT("AddVelocity"), TEXT("Velocity Mode"), TEXT("NewEnumerator2")); // In Cone
			if (Dir) OverrideLiteral(Graph, TEXT("AddVelocity"), TEXT("Velocity"), V3, Vec3Lit(JsonVec3(Dir) * SpeedAvg));
			// Axis follows motion (editor axisMode motion*): Cone Axis = a curve of the travel direction at each track key,
			// sampled by system age at spawn. It launched along the fixed axis (straight up) behind a moving point.
			FString Follow; const TArray<TSharedPtr<FJsonValue>>* Track = nullptr;
			if (E->TryGetStringField(TEXT("followMotion"), Follow) && E->TryGetArrayField(TEXT("sourceTrack"), Track) && Track->Num() > 1)
			{
				const double Sign = Follow == TEXT("backward") ? -1.0 : 1.0;
				TArray<FVector> P; TArray<double> T;
				for (const auto& V : *Track) { const auto& Pair = V->AsArray(); if (Pair.Num() == 2) { T.Add(Pair[0]->AsNumber()); P.Add(JsonVec3(&Pair[1]->AsArray())); } }
				TArray<TSharedPtr<FJsonValue>> DirTrack;
				for (int32 i = 0; i < P.Num(); i++)
				{
					const FVector D = ((P[FMath::Max(1, i)] - P[FMath::Max(0, i - 1)]) * Sign).GetSafeNormal();
					if (D.IsNearlyZero()) continue;
					TArray<TSharedPtr<FJsonValue>> Pair = { MakeShared<FJsonValueNumber>(T[i]), MakeShared<FJsonValueArray>(TArray<TSharedPtr<FJsonValue>>{ MakeShared<FJsonValueNumber>(D.X), MakeShared<FJsonValueNumber>(D.Y), MakeShared<FJsonValueNumber>(D.Z) }) };
					DirTrack.Add(MakeShared<FJsonValueArray>(Pair));
				}
				UNiagaraNodeFunctionCall* AddVel = nullptr;
				for (UEdGraphNode* N : Graph->Nodes) if (auto* Fn = Cast<UNiagaraNodeFunctionCall>(N)) if (Fn->GetFunctionName().Contains(TEXT("AddVelocity"))) { AddVel = Fn; break; }
				const bool bOk = AddVel && DirTrack.Num() && SetSourceTrackCurve(AddVel, TEXT("Cone Axis"), DirTrack);
				UE_LOG(LogVfxImporter, Display, TEXT("   axis follows motion (%s): %d keys %s"), *Follow, DirTrack.Num(), bOk ? TEXT("wired") : TEXT("NOT wired"));
			}
		}
		// 'Minimal': no spawn module exists on this template; see fromPlan.ts's report item for this case.
	}
}

bool UVfxNiagaraImporter::ImportPackage(const FString& PackageDir, const FString& DestPath, bool bReplace)
{
	UE_LOG(LogVfxImporter, Warning, TEXT("=== ImportPackage(%s -> %s) ==="), *PackageDir, *DestPath);

	const FString JsonPath = PackageDir / TEXT("effect.json");
	FString JsonText;
	if (!FFileHelper::LoadFileToString(JsonText, *JsonPath))
	{
		UE_LOG(LogVfxImporter, Error, TEXT("Cannot read %s"), *JsonPath);
		return false;
	}
	TSharedPtr<FJsonObject> Root;
	TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonText);
	if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid())
	{
		UE_LOG(LogVfxImporter, Error, TEXT("Cannot parse %s"), *JsonPath);
		return false;
	}
	const FString Name = Root->GetStringField(TEXT("name"));
	GDocTicks = (int32)Root->GetNumberField(TEXT("durationTicks"));
	UE_LOG(LogVfxImporter, Warning, TEXT("Effect: %s"), *Name);
	const FString SystemName = TEXT("NS_") + Name, SystemPackage = DestPath / SystemName;
	// Without a user to ask, CreateAsset refuses to overwrite, but only after the meshes below were already rebuilt.
	if (!bReplace && (IsRunningCommandlet() || FApp::IsUnattended()) && FPackageName::DoesPackageExist(SystemPackage))
	{
		UE_LOG(LogVfxImporter, Error, TEXT("%s already exists. Nothing was changed: add -Replace to import over it (your own edits to it are lost), or choose another -Dest."), *SystemPackage);
		return false;
	}

	// --- Textures ---
	TMap<FString, UTexture2D*> Textures;
	const TArray<TSharedPtr<FJsonValue>>* TexList = nullptr;
	if (Root->TryGetArrayField(TEXT("textures"), TexList))
	{
		for (const auto& T : *TexList)
		{
			const FString File = T->AsString();
			const FString Disk = PackageDir / TEXT("Textures") / File;
			if (!FPaths::FileExists(Disk)) { UE_LOG(LogVfxImporter, Warning, TEXT("Texture not found in package: %s"), *Disk); continue; }
			if (UTexture2D* Tex = ImportTexture(Disk, DestPath)) Textures.Add(File, Tex);
		}
	}
	UMaterial* AdditiveBase = GetOrCreateBaseMaterial(DestPath, true);
	UMaterial* TranslucentBase = GetOrCreateBaseMaterial(DestPath, false);

	// --- NiagaraSystem ---
	// Emitters go in through the factory's EmittersToAddToNewSystem: that path (FNiagaraEditorUtilities::AddEmitterToSystem)
	// also wires each emitter into the system scripts. UNiagaraSystem::AddEmitterHandle alone does not, and such a system
	// has nothing running: it completes on its first tick and never draws (the 2026-10-01 "black frame").
	// Ribbon meshes are built (and saved) first: their builds can garbage-collect unreferenced objects such as the
	// factory and loaded templates below.
	TArray<FRibbonSlice> Slices;
	const TArray<TSharedPtr<FJsonValue>>* RibbonList = nullptr;
	if (Root->TryGetArrayField(TEXT("ribbons"), RibbonList))
		for (const auto& Item : *RibbonList) BuildRibbonSlices(DestPath, Item->AsObject(), Slices);
	// Many-particle trails baked from the editor simulation (IR trailRibbons): drawn exactly like ribbons.
	if (Root->TryGetArrayField(TEXT("trailRibbons"), RibbonList))
		for (const auto& Item : *RibbonList) BuildRibbonSlices(DestPath, Item->AsObject(), Slices);

	struct FPending { TSharedPtr<FJsonObject> E; FString Name; FString Template; bool bLight = false; int32 Slice = -1; bool bTrail = false; TSharedPtr<FJsonObject> Mesh; bool bFlash = false; };
	TArray<FPending> Pending;
	UNiagaraSystemFactoryNew* SysFactory = NewObject<UNiagaraSystemFactoryNew>();
	SysFactory->AddToRoot(); // mesh builds below can run a garbage collection
	const TArray<TSharedPtr<FJsonValue>>* Emitters = nullptr;
	if (Root->TryGetArrayField(TEXT("emitters"), Emitters))
	{
		for (const auto& Item : *Emitters)
		{
			const TSharedPtr<FJsonObject> E = Item->AsObject();
			const FString EName = E->GetStringField(TEXT("name"));
			const FString Template = E->GetStringField(TEXT("suggestedTemplate"));
			const TCHAR* TemplatePath =
				Template == TEXT("SimpleSpriteBurst") ? TEXT("/Niagara/DefaultAssets/Templates/Emitters/SimpleSpriteBurst.SimpleSpriteBurst") :
				Template == TEXT("Minimal") ? TEXT("/Niagara/DefaultAssets/Templates/Emitters/Minimal.Minimal") :
				TEXT("/Niagara/DefaultAssets/Templates/Emitters/Fountain.Fountain");
			UNiagaraEmitter* Tmpl = LoadTemplate(TemplatePath);
			if (!Tmpl) { UE_LOG(LogVfxImporter, Error, TEXT("Skipping emitter %s: template load failed"), *EName); continue; }
			SysFactory->EmittersToAddToNewSystem.Add(FVersionedNiagaraEmitter(Tmpl, Tmpl->GetExposedVersion().VersionGuid));
			Pending.Add({ E, EName, Template });
		}
	}
	// Screen flashes: ordinary single-particle sprite emitters, then the flash material (depth test off) below.
	const TArray<TSharedPtr<FJsonValue>>* FlashEmitters = nullptr;
	if (Root->TryGetArrayField(TEXT("flashEmitters"), FlashEmitters))
	{
		if (UNiagaraEmitter* Tmpl = LoadTemplate(TEXT("/Niagara/DefaultAssets/Templates/Emitters/SimpleSpriteBurst.SimpleSpriteBurst")))
			for (const auto& Item : *FlashEmitters)
			{
				const TSharedPtr<FJsonObject> F = Item->AsObject();
				SysFactory->EmittersToAddToNewSystem.Add(FVersionedNiagaraEmitter(Tmpl, Tmpl->GetExposedVersion().VersionGuid));
				Pending.Add({ F, F->GetStringField(TEXT("name")), TEXT("SimpleSpriteBurst"), false, -1, false, nullptr, true });
			}
	}
	// Mesh particles: their emitter goes through the sprite path, then ConfigureMeshParticles swaps in a mesh renderer.
	const TArray<TSharedPtr<FJsonValue>>* MeshEmitters = nullptr;
	if (Root->TryGetArrayField(TEXT("meshEmitters"), MeshEmitters))
	{
		for (const auto& Item : *MeshEmitters)
		{
			const TSharedPtr<FJsonObject> ME = Item->AsObject();
			const TSharedPtr<FJsonObject>* EO = nullptr;
			if (!ME->TryGetObjectField(TEXT("emitter"), EO)) continue;
			const FString Template = (*EO)->GetStringField(TEXT("suggestedTemplate")) == TEXT("SimpleSpriteBurst") ? TEXT("SimpleSpriteBurst") : TEXT("Fountain");
			UNiagaraEmitter* Tmpl = LoadTemplate(Template == TEXT("SimpleSpriteBurst") ? TEXT("/Niagara/DefaultAssets/Templates/Emitters/SimpleSpriteBurst.SimpleSpriteBurst") : TEXT("/Niagara/DefaultAssets/Templates/Emitters/Fountain.Fountain"));
			if (!Tmpl) continue;
			SysFactory->EmittersToAddToNewSystem.Add(FVersionedNiagaraEmitter(Tmpl, Tmpl->GetExposedVersion().VersionGuid));
			Pending.Add({ *EO, (*EO)->GetStringField(TEXT("name")), Template, false, -1, false, ME });
		}
	}
	// Particle trails: Fountain supplies continuous spawning and the standard age/colour update modules.
	const TArray<TSharedPtr<FJsonValue>>* Trails = nullptr;
	if (Root->TryGetArrayField(TEXT("trails"), Trails))
	{
		for (const auto& Item : *Trails)
		{
			// ON by default since 2026-10-17: Bolt/Needle/Orb import without the old crash and were seen rendering as comet
			// tails along the flight. -VfxNoParticleTrails leaves them out.
			if (FParse::Param(FCommandLine::Get(), TEXT("VfxNoParticleTrails"))) { UE_LOG(LogVfxImporter, Display, TEXT("Particle trails skipped (-VfxNoParticleTrails)")); break; }
			const auto Trail = Item->AsObject();
			int32 Start = 0, End = 0;
			if (!ParticleTrailWindow(Trail, Start, End))
			{
				UE_LOG(LogVfxImporter, Warning, TEXT("Skipping particle trail %s: requires one moving head with sourceTrack and a positive lifetime/window; many-particle trails are not supported"), Trail.IsValid() ? *Trail->GetStringField(TEXT("name")) : TEXT("(invalid)"));
				continue;
			}
			UNiagaraEmitter* Tmpl = LoadTemplate(TEXT("/Niagara/DefaultAssets/Templates/Emitters/Fountain.Fountain"));
			if (!Tmpl) { UE_LOG(LogVfxImporter, Warning, TEXT("Skipping particle trail %s: Fountain template load failed"), *Trail->GetStringField(TEXT("name"))); continue; }
			SysFactory->EmittersToAddToNewSystem.Add(FVersionedNiagaraEmitter(Tmpl, Tmpl->GetExposedVersion().VersionGuid));
			Pending.Add({ Trail, Trail->GetStringField(TEXT("name")) + TEXT("_Trail"), TEXT("Fountain"), false, -1, true });
		}
	}
	// Lights: one single-particle emitter each (SimpleSpriteBurst) carrying a Niagara Light renderer.
	const TArray<TSharedPtr<FJsonValue>>* LightList = nullptr;
	if (Root->TryGetArrayField(TEXT("lights"), LightList))
	{
		if (UNiagaraEmitter* Tmpl = LoadTemplate(TEXT("/Niagara/DefaultAssets/Templates/Emitters/SimpleSpriteBurst.SimpleSpriteBurst")))
		{
			for (const auto& Item : *LightList)
			{
				const TSharedPtr<FJsonObject> L = Item->AsObject();
				SysFactory->EmittersToAddToNewSystem.Add(FVersionedNiagaraEmitter(Tmpl, Tmpl->GetExposedVersion().VersionGuid));
				Pending.Add({ L, L->GetStringField(TEXT("name")), TEXT("SimpleSpriteBurst"), true });
			}
		}
	}
	// Ribbons (beams, lightning): baked mesh slices, one single-particle emitter each with a Mesh renderer.
	{
		if (UNiagaraEmitter* Tmpl = Slices.Num() ? LoadTemplate(TEXT("/Niagara/DefaultAssets/Templates/Emitters/SimpleSpriteBurst.SimpleSpriteBurst")) : nullptr)
		{
			for (int32 k = 0; k < Slices.Num(); k++)
			{
				SysFactory->EmittersToAddToNewSystem.Add(FVersionedNiagaraEmitter(Tmpl, Tmpl->GetExposedVersion().VersionGuid));
				Pending.Add({ nullptr, Slices[k].Name, TEXT("SimpleSpriteBurst"), false, k });
			}
		}
	}
	IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get();
	UNiagaraSystem* Old = bReplace ? LoadObject<UNiagaraSystem>(nullptr, *(SystemPackage + TEXT(".") + SystemName), nullptr, LOAD_NoWarn | LOAD_Quiet) : nullptr;
	UObject* NewAsset = nullptr;
	if (Old)
	{
		// Move the old system out of its package and build the new one there. (Deleting it first left the package
		// registered now and then, and CreateAsset refused.)
		UPackage* Package = Old->GetOutermost();
		Package->FullyLoad();
		Old->ClearFlags(RF_Public | RF_Standalone);
		Old->Rename(nullptr, GetTransientPackage(), REN_DontCreateRedirectors | REN_NonTransactional);
		NewAsset = static_cast<UFactory*>(SysFactory)->FactoryCreateNew(UNiagaraSystem::StaticClass(), Package, FName(*SystemName), RF_Public | RF_Standalone | RF_Transactional, nullptr, GWarn);
		if (NewAsset && !IsRunningCommandlet())
		{
			TArray<UObject*> Replaced = { Old };
			ObjectTools::ForceReplaceReferences(NewAsset, Replaced); // open levels keep playing the effect
		}
	}
	else NewAsset = AssetTools.CreateAsset(SystemName, DestPath, UNiagaraSystem::StaticClass(), SysFactory);
	SysFactory->RemoveFromRoot();
	UNiagaraSystem* System = Cast<UNiagaraSystem>(NewAsset);
	if (!System) { UE_LOG(LogVfxImporter, Error, TEXT("CreateAsset(NiagaraSystem) failed (may already exist at %s/%s)"), *DestPath, *SystemName); return false; }

	// Fixed bounds over the whole effect, on the system and every emitter, so offset sprites (Bolt's impact flash 8 m
	// out) are never culled by dynamic bounds that lag behind them. It fixed the flash next to Bolt's track-following
	// light in a seek-to-last-frame capture (work/unreal/bisF); the remaining vanishing there was the capture's seek,
	// not the asset (see tools/unreal-capture-mrq.py).
	FBox EffectBounds(ForceInit); EffectBounds += FVector::ZeroVector;
	{
		double Margin = 0.0;
		GrowEffectBounds(MakeShared<FJsonValueObject>(Root), EffectBounds, Margin);
		EffectBounds = EffectBounds.ExpandBy(Margin + 100.0);
		System->bFixedBounds = true;
		System->SetFixedBounds(EffectBounds);
		UE_LOG(LogVfxImporter, Display, TEXT("Fixed bounds %s (margin %.0f cm)"), *EffectBounds.ToString(), Margin + 100.0);
	}

	int32 EmitterCount = 0;
	TArray<FNiagaraEmitterHandle>& Handles = System->GetEmitterHandles();
	if (Handles.Num() != Pending.Num()) UE_LOG(LogVfxImporter, Error, TEXT("Expected %d emitters in the new system, found %d"), Pending.Num(), Handles.Num());
	for (int32 i = 0; i < FMath::Min(Handles.Num(), Pending.Num()); i++)
	{
		const TSharedPtr<FJsonObject> E = Pending[i].E;
		const FString& EName = Pending[i].Name;
		const FString& Template = Pending[i].Template;
		FNiagaraEmitterHandle& Handle = Handles[i];
		Handle.SetName(FName(*EName), *System);
		UE_LOG(LogVfxImporter, Warning, TEXT(" + emitter %s (template %s)"), *EName, *Template);

		FVersionedNiagaraEmitterData* Data = Handle.GetEmitterData();
		if (!Data) { UE_LOG(LogVfxImporter, Error, TEXT("   no emitter data for %s"), *EName); continue; }
		Data->CalculateBoundsMode = ENiagaraEmitterCalculateBoundMode::Fixed;
		Data->FixedBounds = EffectBounds;
		if (Pending[i].bLight) { BuildLightEmitter(Handle, Data, E); EmitterCount++; continue; }
		if (Pending[i].Slice >= 0) { BuildRibbonEmitter(Handle, Data, Slices[Pending[i].Slice]); EmitterCount++; continue; }
		if (Pending[i].bTrail) { BuildParticleTrailEmitter(Handle, Data, E, DestPath, Textures); EmitterCount++; continue; }

		// Material: an MIC over the shared Additive/Translucent base, per the emitter's texture + blend mode.
		const FString Blend = E->GetStringField(TEXT("blend"));
		const bool bAdditive = Blend == TEXT("additive");
		FString TexFile; E->TryGetStringField(TEXT("textureFile"), TexFile);
		UTexture2D** FoundTex = TexFile.IsEmpty() ? nullptr : Textures.Find(TexFile);
		int32 Cols = 1, Rows = 1;
		const TSharedPtr<FJsonObject>* Flip = nullptr;
		int32 StaticCell = 0; bool bStaticCell = false;
		if (E->TryGetObjectField(TEXT("flipbook"), Flip)) { Cols = (int32)(*Flip)->GetNumberField(TEXT("columns")); Rows = (int32)(*Flip)->GetNumberField(TEXT("rows")); bStaticCell = StaticSheetCell(*Flip, StaticCell); }
		UMaterial* Base = (Cols > 1 || Rows > 1) ? GetOrCreateBaseMaterial(DestPath, bAdditive, Cols, Rows, bStaticCell) : (bAdditive ? AdditiveBase : TranslucentBase);
		const FString Tag = FString(bAdditive ? TEXT("Add") : TEXT("Trans")) + ((Cols > 1 || Rows > 1) ? FString(bStaticCell ? TEXT("SubUVCell") : TEXT("SubUV")) : FString());
		UMaterialInstanceConstant* MIC = FoundTex ? GetOrCreateTextureMaterial(DestPath, Base, *FoundTex, Tag) : nullptr;
		for (UNiagaraRendererProperties* Renderer : Data->GetRenderers())
		{
			if (auto* Sprite = Cast<UNiagaraSpriteRendererProperties>(Renderer))
			{
				if (Cols > 1 || Rows > 1) Sprite->SubImageSize = FVector2D(Cols, Rows);
				if (Pending[i].bFlash) Sprite->Material = GetOrCreateFlashMaterial(DestPath);
				else if (MIC) Sprite->Material = MIC;
				else UE_LOG(LogVfxImporter, Warning, TEXT("   no texture for %s; keeping the template's default sprite material"), *EName);
				if (E->GetStringField(TEXT("alignment")) == TEXT("velocity")) Sprite->Alignment = ENiagaraSpriteAlignment::VelocityAligned;
			}
		}
		// Flat quads (editor worldAxis, IR facingAxis): face Particles.SpriteFacing, aligned to Particles.SpriteAlignment, both
		// written once at spawn by a Set Parameters module. They stood upright facing the camera (feature grid, 2026-10-30).
		const TArray<TSharedPtr<FJsonValue>>* Facing = nullptr;
		if (E->TryGetArrayField(TEXT("facingAxis"), Facing) && Facing->Num() >= 3)
		{
			const FVector N = JsonVec3(Facing).GetSafeNormal(), Up = FMath::Abs(N.X) > 0.9 ? FVector(0, 0, 1) : FVector(1, 0, 0);
			for (UNiagaraRendererProperties* Renderer : Data->GetRenderers())
				if (auto* Sprite = Cast<UNiagaraSpriteRendererProperties>(Renderer)) { Sprite->FacingMode = ENiagaraSpriteFacingMode::CustomFacingVector; Sprite->Alignment = ENiagaraSpriteAlignment::CustomAlignment; }
			UNiagaraScript* Spawn = Data->SpawnScriptProps.Script;
			UNiagaraScriptSource* Src = Spawn ? Cast<UNiagaraScriptSource>(Spawn->GetLatestSource()) : nullptr;
			UNiagaraNodeOutput* Out = Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(ENiagaraScriptUsage::ParticleSpawnScript, Spawn->GetUsageId()) : nullptr;
			const auto Str = [](const FVector& V) { return FString::Printf(TEXT("%f,%f,%f"), V.X, V.Y, V.Z); };
			if (Out) FNiagaraStackGraphUtilities::AddParameterModuleToStack({ SYS_PARAM_PARTICLES_SPRITE_FACING, SYS_PARAM_PARTICLES_SPRITE_ALIGNMENT }, *Out, INDEX_NONE, { Str(N), Str(Up) });
			UE_LOG(LogVfxImporter, Display, TEXT("   flat sprite %s: facing %s"), *EName, *Str(N));
		}

		UNiagaraScript* SpawnScript = Data->SpawnScriptProps.Script;
		UNiagaraScriptSource* Source = SpawnScript ? Cast<UNiagaraScriptSource>(SpawnScript->GetLatestSource()) : nullptr;
		if (Template == TEXT("SimpleSpriteBurst")) AddMotionModules(Data);
		if (Source && Source->NodeGraph) ApplyEmitterOverrides(Source->NodeGraph, E, Template);
		else UE_LOG(LogVfxImporter, Error, TEXT("   no spawn-script graph for %s; module overrides skipped"), *EName);
		ApplyForces(Data, E);
		ApplySpriteSourceTrack(Data, E); // After the solver: an attached rider must end the update at its anchor.
		if (Pending[i].Mesh.IsValid()) ConfigureMeshParticles(Handle, Data, Pending[i].Mesh, E, PackageDir, DestPath);

		EmitterCount++;
	}

	// The editor's draw order (IR "order"): Niagara would draw emitters in the order they were added, sprites before ribbons.
	for (int32 i = 0; i < FMath::Min(Handles.Num(), Pending.Num()); i++)
	{
		int32 Order = Pending[i].Slice >= 0 ? Slices[Pending[i].Slice].Order : 0;
		if (Pending[i].E.IsValid()) Pending[i].E->TryGetNumberField(TEXT("order"), Order);
		if (FVersionedNiagaraEmitterData* Data = Handles[i].GetEmitterData())
			for (UNiagaraRendererProperties* R : Data->GetRenderers()) if (R) R->SortOrderHint = Order;
	}

	System->RequestCompile(true);
	UE_LOG(LogVfxImporter, Warning, TEXT("RequestCompile issued; waiting..."));
	System->WaitForCompilationComplete(true, false);
	UE_LOG(LogVfxImporter, Warning, TEXT("Compile wait returned. Outstanding=%d"), System->HasOutstandingCompilationRequests());
	// VFX_UE_DUMP_MODULES=1: the force inputs as compiled (rapid iteration parameters of each emitter's update script).
	if (FPlatformMisc::GetEnvironmentVariable(TEXT("VFX_UE_DUMP_MODULES")) == TEXT("1"))
		for (const FNiagaraEmitterHandle& H : System->GetEmitterHandles())
		{
			const FVersionedNiagaraEmitterData* D = H.GetEmitterData();
			const UNiagaraScript* U = D ? D->UpdateScriptProps.Script : nullptr;
			if (!U) continue;
			TArray<FNiagaraVariable> Vars; U->RapidIterationParameters.GetParameters(Vars);
			for (const FNiagaraVariable& V : Vars)
			{
				const FString VarName = V.GetName().ToString();
				if (!VarName.Contains(TEXT("Attract")) && !VarName.Contains(TEXT("Vortex")) && !VarName.Contains(TEXT("Kill")) && !VarName.Contains(TEXT("Falloff")) && !VarName.Contains(TEXT("TransformPosition"))) continue;
				const uint8* P = U->RapidIterationParameters.GetParameterData(V);
				FString Val = TEXT("?");
				if (P && V.GetSizeInBytes() == 4) Val = FString::Printf(TEXT("%g / int %d"), *(const float*)P, *(const int32*)P);
				else if (P && V.GetSizeInBytes() == 12) { const float* F3 = (const float*)P; Val = FString::Printf(TEXT("%g,%g,%g"), F3[0], F3[1], F3[2]); }
				UE_LOG(LogVfxImporter, Warning, TEXT("RIP %s %s [%s] = %s"), *H.GetName().ToString(), *VarName, *V.GetType().GetName(), *Val);
			}
		}

	const bool bSaved = SaveAssetObj(System);
	UE_LOG(LogVfxImporter, Warning, TEXT("=== ImportPackage done: %d emitter(s), saved=%d ==="), EmitterCount, bSaved ? 1 : 0);
	return bSaved && EmitterCount > 0;
}

void UVfxNiagaraImporter::DumpTemplates()
{
	// Module internals (custom HLSL and called functions) of the force modules the importer adds.
	for (const TCHAR* Path : { TEXT("/Niagara/Modules/Update/Forces/PointAttractionForce.PointAttractionForce"), TEXT("/Niagara/Modules/Update/Forces/VortexForce.VortexForce") })
	{
		UNiagaraScript* Script = LoadObject<UNiagaraScript>(nullptr, Path);
		UNiagaraScriptSource* Src = Script ? Cast<UNiagaraScriptSource>(Script->GetLatestSource()) : nullptr;
		if (!Src || !Src->NodeGraph) { UE_LOG(LogVfxImporter, Warning, TEXT("DUMPMOD %s: no graph"), Path); continue; }
		for (UEdGraphNode* Node : Src->NodeGraph->Nodes)
		{
			FString Extra;
			// UNiagaraNodeCustomHlsl is not exported: read its CustomHlsl UPROPERTY by reflection.
			if (FStrProperty* Prop = FindFProperty<FStrProperty>(Node->GetClass(), TEXT("CustomHlsl"))) Extra = Prop->GetPropertyValue_InContainer(Node).Replace(TEXT("\n"), TEXT(" | ")).Replace(TEXT("\r"), TEXT(""));
			if (UNiagaraNodeFunctionCall* Fn = Cast<UNiagaraNodeFunctionCall>(Node)) Extra += TEXT(" fn=") + Fn->GetFunctionName();
			UE_LOG(LogVfxImporter, Warning, TEXT("DUMPMOD %s | %s | %s | %s"), Path, *Node->GetClass()->GetName(), *Node->GetNodeTitle(ENodeTitleType::ListView).ToString().Replace(TEXT("\n"), TEXT(" ")), *Extra);
		}
	}
	const TCHAR* Paths[] = {
		TEXT("/Niagara/DefaultAssets/Templates/Emitters/Fountain.Fountain"),
		TEXT("/Niagara/DefaultAssets/Templates/Emitters/SimpleSpriteBurst.SimpleSpriteBurst"),
	};
	for (const TCHAR* Path : Paths)
	{
		UNiagaraEmitter* Tmpl = LoadTemplate(Path);
		FVersionedNiagaraEmitterData* Data = Tmpl ? Tmpl->GetEmitterData(Tmpl->GetExposedVersion().VersionGuid) : nullptr;
		if (!Data) continue;
		UNiagaraScriptSource* Source = Data->SpawnScriptProps.Script ? Cast<UNiagaraScriptSource>(Data->SpawnScriptProps.Script->GetLatestSource()) : nullptr;
		if (!Source || !Source->NodeGraph) continue;
		UE_LOG(LogVfxImporter, Warning, TEXT("DUMP template %s: %d nodes"), Path, Source->NodeGraph->Nodes.Num());
		for (UEdGraphNode* Node : Source->NodeGraph->Nodes)
		{
			FString Extra;
			if (UNiagaraNodeFunctionCall* Fn = Cast<UNiagaraNodeFunctionCall>(Node))
			{
				Extra = FString::Printf(TEXT("function=%s inputs="), *Fn->GetFunctionName());
				TArray<FNiagaraVariable> Inputs;
				FNiagaraStackGraphUtilities::GetStackFunctionInputs(*Fn, Inputs, FCompileConstantResolver(), FNiagaraStackGraphUtilities::ENiagaraGetStackFunctionInputPinsOptions::ModuleInputsOnly);
				for (const FNiagaraVariable& V : Inputs) Extra += FString::Printf(TEXT("[%s:%s] "), *V.GetName().ToString(), *V.GetType().GetName());
				Extra += TEXT(" pins=");
				for (UEdGraphPin* Pin : Fn->Pins)
					if (const UEnum* En = Cast<UEnum>(Pin->PinType.PinSubCategoryObject.Get()))
					{
						FString Names; for (int32 k = 0; k < En->NumEnums() - 1; k++) Names += FString::Printf(TEXT("%s=%s;"), *En->GetNameStringByIndex(k), *En->GetDisplayNameTextByIndex(k).ToString());
						UE_LOG(LogVfxImporter, Warning, TEXT("DUMPENUM %s.%s: %s"), *Fn->GetFunctionName(), *Pin->PinName.ToString(), *Names);
					}
				for (UEdGraphPin* Pin : Fn->Pins) Extra += FString::Printf(TEXT("{%s%s='%s'%s} "), Pin->Direction == EGPD_Input ? TEXT("in:") : TEXT("out:"), *Pin->PinName.ToString(), *Pin->DefaultValue, Pin->LinkedTo.Num() ? *FString::Printf(TEXT(" <- %s"), *Pin->LinkedTo[0]->GetOwningNode()->GetNodeTitle(ENodeTitleType::ListView).ToString()) : TEXT(""));
			}
			if (UNiagaraNodeInput* In = Cast<UNiagaraNodeInput>(Node))
			{
				UNiagaraDataInterface* DI = NodeInputDataInterface(In);
				Extra = FString::Printf(TEXT("input=%s type=%s di=%s"), *In->Input.GetName().ToString(), *In->Input.GetType().GetName(), DI ? *DI->GetClass()->GetName() : TEXT("-"));
			}
			UE_LOG(LogVfxImporter, Warning, TEXT("DUMP   %s | %s | %s"), *Node->GetClass()->GetName(), *Node->GetNodeTitle(ENodeTitleType::ListView).ToString(), *Extra);
		}
	}
}
