#include "VfxBodies.h"
#include "VfxAssets.h"
#include "VfxMaterialNodes.h"
#include "Dom/JsonObject.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "Materials/MaterialExpressionConstant2Vector.h"
#include "Materials/MaterialExpressionParticleColor.h"
#include "Materials/MaterialExpressionParticlePositionWS.h"
#include "Materials/MaterialExpressionParticleRelativeTime.h"
#include "Materials/MaterialExpressionTextureObject.h"
#include "Materials/MaterialExpressionUtils.h"
#include "Materials/MaterialExpressionVertexColor.h"
#include "Materials/MaterialExpressionWorldPosition.h"
#include "MeshDescription.h"
#include "Misc/FileHelper.h"
#include "StaticMeshAttributes.h"

DEFINE_LOG_CATEGORY_STATIC(LogVfxBodies, Log, All);

namespace
{
	/** Ambient fill of lit objects, as for mesh particles (MeshAmbient in VfxNiagaraImporter.cpp). */
	constexpr float Ambient = 0.3f;
	constexpr int32 FloatsPerVertex = 15; // BODY_VERTEX in bodyFrames.ts

	using namespace VfxMaterialNodes;
}

UMaterialInterface* VfxBodies::CreateMaterial(const FString& DestRoot, const TSharedPtr<FJsonObject>& B, UTexture2D* Picture)
{
	const FString Name = TEXT("M_") + B->GetStringField(TEXT("name")) + TEXT("_3D"), Folder = DestRoot / TEXT("_Materials"), Blend = B->GetStringField(TEXT("blend"));
	UMaterial* Mat = Open(Folder, Name);
	if (!Mat) { UE_LOG(LogVfxBodies, Error, TEXT("CreateAsset(Material %s) failed"), *Name); return nullptr; }

	const bool bLit = B->GetBoolField(TEXT("lit")), bAdditive = Blend == TEXT("additive"), bSee = bAdditive || Blend == TEXT("translucent");
	const float Emission = (float)B->GetNumberField(TEXT("emission"));
	Mat->SetShadingModel(bLit ? MSM_DefaultLit : MSM_Unlit);
	Mat->BlendMode = bAdditive ? BLEND_Additive : bSee ? BLEND_Translucent : Blend == TEXT("cutout") ? BLEND_Masked : BLEND_Opaque;
	Mat->OpacityMaskClipValue = (float)B->GetNumberField(TEXT("cutoff"));
	Mat->TwoSided = B->GetBoolField(TEXT("twoSided"));
	Mat->bUsedWithNiagaraMeshParticles = true;
	if (bSee && bLit) Mat->TranslucencyLightingMode = TLM_SurfacePerPixelLighting;

	auto* Age = Node<UMaterialExpressionParticleRelativeTime>(Mat, -900, 600);
	auto* Here = Node<UMaterialExpressionWorldPosition>(Mat, -900, 700);
	auto* Origin = Node<UMaterialExpressionParticlePositionWS>(Mat, -900, 800);
	// Camera-relative positions are plain float3; the absolute ones differ in type between the two nodes and do not compile.
	Here->WorldPositionShaderOffset = WPT_CameraRelativeNoOffsets;
	Origin->OriginType = EPositionOrigin::CameraRelative;
	// Triangles of every other moment shrink to a point: they cost no pixels.
	UMaterialEditingLibrary::ConnectMaterialProperty(Code(Mat, TEXT("return (Age >= Span.x && Age < Span.y) ? float3(0, 0, 0) : Origin - Here;"), CMOT_Float3,
		{ { TEXT("Age"), Age }, { TEXT("Span"), Uv(Mat, 1, -900, 500) }, { TEXT("Origin"), Origin }, { TEXT("Here"), Here } }, -500, 600), TEXT(""), MP_WorldPositionOffset);

	auto* Tint = Node<UMaterialExpressionVertexColor>(Mat, -900, 0);
	auto* Gain = Node<UMaterialExpressionParticleColor>(Mat, -900, 150);
	TArray<TPair<FName, UMaterialExpression*>> In = { { TEXT("Tint"), Tint }, { TEXT("Gain"), Gain } };
	FString Hlsl = TEXT("float4 C = float4(Tint.rgb * Tint.rgb * Gain.rgb, TintAlpha);\n");
	auto* TintAlpha = Code(Mat, TEXT("return A;"), CMOT_Float1, {}, -700, 80);
	{ FCustomInput I; I.InputName = TEXT("A"); I.Input.Connect(4, Tint); TintAlpha->Inputs.Add(I); }
	In.Add({ TEXT("TintAlpha"), TintAlpha });
	if (Picture)
	{
		auto* Tex = Node<UMaterialExpressionTextureObject>(Mat, -900, 300);
		Tex->Texture = Picture;
		Tex->SamplerType = MaterialExpressionUtils::GetSamplerTypeForTexture(Picture);
		auto* Grid = Node<UMaterialExpressionConstant2Vector>(Mat, -900, 400);
		Grid->R = (float)B->GetNumberField(TEXT("columns")); Grid->G = (float)B->GetNumberField(TEXT("rows"));
		In.Add({ TEXT("Tex"), Tex }); In.Add({ TEXT("Grid"), Grid }); In.Add({ TEXT("At"), Uv(Mat, 0, -900, 450) }); In.Add({ TEXT("Cell"), Uv(Mat, 2, -900, 550) });
		// uv runs from the bottom left; the cell keeps clear of its neighbours.
		Hlsl += FString::Printf(TEXT("float2 F = clamp(%s, 0.002, 0.998); float N = floor(Cell.x + 0.5);\n"
			"float2 P = (float2(fmod(N, Grid.x), floor(N / Grid.x)) + float2(F.x, 1 - F.y)) / Grid;\n"
			"float4 T = Texture2DSampleGrad(Tex, TexSampler, P, ddx(At) / Grid, ddy(At) / Grid);\n"
			"C *= T;\n"), B->GetBoolField(TEXT("repeats")) ? TEXT("frac(At)") : TEXT("At"));
	}
	Hlsl += TEXT("return C;");
	auto* Look = Code(Mat, *Hlsl, CMOT_Float4, In, -500, 0);
	auto* Rgb = Code(Mat, TEXT("return C.rgb;"), CMOT_Float3, { { TEXT("C"), Look } }, -250, 0);
	auto* Alpha = Code(Mat, TEXT("return C.a;"), CMOT_Float1, { { TEXT("C"), Look } }, -250, 200);
	const auto Glow = [&](float K) { return Code(Mat, *FString::Printf(TEXT("return C.rgb * %f;"), K), CMOT_Float3, { { TEXT("C"), Look } }, -250, 100); };
	if (bLit)
	{
		UMaterialEditingLibrary::ConnectMaterialProperty(Rgb, TEXT(""), MP_BaseColor);
		UMaterialEditingLibrary::ConnectMaterialProperty(Number(Mat, (float)B->GetNumberField(TEXT("roughness")), -250, 300), TEXT(""), MP_Roughness);
		UMaterialEditingLibrary::ConnectMaterialProperty(Number(Mat, (float)B->GetNumberField(TEXT("metalness")), -250, 350), TEXT(""), MP_Metallic);
	}
	UMaterialEditingLibrary::ConnectMaterialProperty(Glow(bLit ? Ambient + Emission : 1.0f + Emission), TEXT(""), MP_EmissiveColor);
	if (bSee) UMaterialEditingLibrary::ConnectMaterialProperty(Alpha, TEXT(""), MP_Opacity);
	else if (Mat->BlendMode == BLEND_Masked) UMaterialEditingLibrary::ConnectMaterialProperty(Alpha, TEXT(""), MP_OpacityMask);
	UMaterialEditingLibrary::RecompileMaterial(Mat);
	VfxAssets::Save(Mat);
	return Mat;
}

UStaticMesh* VfxBodies::BuildMesh(const FString& File, const FString& DestRoot, const FString& AssetName, UMaterialInterface* Material)
{
	TArray<uint8> Bytes;
	if (!FFileHelper::LoadFileToArray(Bytes, *File) || Bytes.Num() < 8) { UE_LOG(LogVfxBodies, Error, TEXT("Cannot read %s"), *File); return nullptr; }
	const uint32* Head = reinterpret_cast<const uint32*>(Bytes.GetData());
	const int64 Vertices = Head[0], Indices = Head[1];
	if (Vertices <= 0 || Indices <= 0 || Bytes.Num() != 8 + (Vertices * FloatsPerVertex + Indices) * 4) { UE_LOG(LogVfxBodies, Error, TEXT("%s is damaged"), *File); return nullptr; }
	const float* F = reinterpret_cast<const float*>(Bytes.GetData() + 8);
	const uint32* Tri = reinterpret_cast<const uint32*>(F + Vertices * FloatsPerVertex);

	UStaticMesh* Mesh = VfxAssets::OpenStaticMesh(DestRoot / TEXT("Meshes") / AssetName, AssetName);
	Mesh->GetStaticMaterials().Add(FStaticMaterial(Material, FName("Surface"), FName("Surface")));
	FStaticMeshSourceModel& Src = Mesh->AddSourceModel();
	Src.BuildSettings.bRecomputeNormals = false;
	Src.BuildSettings.bRecomputeTangents = false;
	Src.BuildSettings.bGenerateLightmapUVs = false;
	Src.BuildSettings.bRemoveDegenerates = false;
	Src.BuildSettings.bUseFullPrecisionUVs = true; // UV1 holds times
	FMeshDescription* MD = Mesh->CreateMeshDescription(0);
	FStaticMeshAttributes Attr(*MD);
	Attr.Register();
	const FPolygonGroupID Group = MD->CreatePolygonGroup();
	Attr.GetPolygonGroupMaterialSlotNames()[Group] = FName("Surface");
	auto Positions = Attr.GetVertexPositions();
	auto Uvs = Attr.GetVertexInstanceUVs();
	Uvs.SetNumChannels(3);
	auto Colors = Attr.GetVertexInstanceColors();
	auto Normals = Attr.GetVertexInstanceNormals();
	auto Tangents = Attr.GetVertexInstanceTangents();
	auto Signs = Attr.GetVertexInstanceBinormalSigns();
	MD->ReserveNewVertices(Vertices); MD->ReserveNewVertexInstances(Vertices); MD->ReserveNewTriangles(Indices / 3);
	TArray<FVertexInstanceID> Ids; Ids.Reserve(Vertices);
	for (int64 i = 0; i < Vertices; i++, F += FloatsPerVertex)
	{
		const FVertexID V = MD->CreateVertex();
		Positions[V] = FVector3f(F[0], F[1], F[2]);
		const FVertexInstanceID VI = MD->CreateVertexInstance(V);
		const FVector3f N(F[3], F[4], F[5]);
		Normals[VI] = N;
		Tangents[VI] = FVector3f::CrossProduct(FMath::Abs(N.Z) > 0.9f ? FVector3f::XAxisVector : FVector3f::ZAxisVector, N).GetSafeNormal();
		Signs[VI] = 1.f;
		Uvs.Set(VI, 0, FVector2f(F[6], F[7])); Uvs.Set(VI, 1, FVector2f(F[8], F[9])); Uvs.Set(VI, 2, FVector2f(F[10], 0.f));
		// The build stores colours sRGB-encoded and the material reads the bytes as they are.
		const auto Byte = [](float X) { return (uint8)FMath::Clamp(FMath::RoundToInt(X * 255.f), 0, 255); };
		const FLinearColor C(FColor(Byte(F[11]), Byte(F[12]), Byte(F[13])));
		Colors[VI] = FVector4f(C.R, C.G, C.B, F[14]);
		Ids.Add(VI);
	}
	for (int64 i = 0; i + 2 < Indices; i += 3) MD->CreateTriangle(Group, { Ids[Tri[i]], Ids[Tri[i + 1]], Ids[Tri[i + 2]] });
	VfxAssets::FinishStaticMesh(Mesh);
	UE_LOG(LogVfxBodies, Display, TEXT("   3D objects %s: %lld vertices, %lld triangles"), *AssetName, Vertices, Indices / 3);
	return Mesh;
}
