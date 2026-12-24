#include "VfxStripPicture.h"
#include "VfxAssets.h"
#include "VfxMaterialNodes.h"
#include "Dom/JsonObject.h"
#include "Engine/Texture2D.h"
#include "Materials/MaterialExpressionConstant2Vector.h"
#include "Materials/MaterialExpressionParticleColor.h"
#include "Materials/MaterialExpressionTextureObject.h"
#include "Materials/MaterialExpressionTime.h"
#include "Materials/MaterialExpressionUtils.h"
#include "Materials/MaterialExpressionVertexColor.h"

DEFINE_LOG_CATEGORY_STATIC(LogVfxStripPicture, Log, All);

UMaterialInterface* VfxStripPicture::CreateMaterial(const FString& DestRoot, const TSharedPtr<FJsonObject>& R, UTexture2D* Picture)
{
	using namespace VfxMaterialNodes;
	const FString Name = TEXT("M_") + R->GetStringField(TEXT("name")) + TEXT("_Picture");
	UMaterial* Mat = Open(DestRoot / TEXT("_Materials"), Name);
	if (!Mat || !Picture) { UE_LOG(LogVfxStripPicture, Error, TEXT("Cannot make material %s"), *Name); return nullptr; }
	const bool bAdditive = R->GetStringField(TEXT("blend")) == TEXT("additive");
	Mat->SetShadingModel(MSM_Unlit);
	Mat->BlendMode = bAdditive ? BLEND_Additive : BLEND_Translucent;
	Mat->TwoSided = true;
	Mat->bUsedWithNiagaraMeshParticles = true;

	const auto Pair = [&](const TCHAR* Field, float Default, int32 Y) {
		auto* V = Node<UMaterialExpressionConstant2Vector>(Mat, -900, Y);
		const TArray<TSharedPtr<FJsonValue>>* A = nullptr;
		const bool bGiven = R->TryGetArrayField(Field, A) && A->Num() >= 2;
		V->R = bGiven ? (float)(*A)[0]->AsNumber() : Default; V->G = bGiven ? (float)(*A)[1]->AsNumber() : Default;
		return V;
	};
	auto* Grid = Pair(TEXT("sheetGrid"), 1.f, 400);
	auto* Flow = Pair(TEXT("scroll"), 0.f, 480);
	auto* Tex = Node<UMaterialExpressionTextureObject>(Mat, -900, 300);
	Tex->Texture = Picture;
	Tex->SamplerType = MaterialExpressionUtils::GetSamplerTypeForTexture(Picture);
	const bool bWrapU = R->HasField(TEXT("tileCm")) || Flow->R != 0.f, bWrapV = Flow->G != 0.f;
	// uv runs from the bottom left; the cell keeps clear of its neighbours, and a wrap must not reach for a tiny mip.
	const FString Hlsl = FString::Printf(TEXT(
		"float2 F = At + Flow * Seconds; F = clamp(float2(%s, %s), 0.002, 0.998); float N = floor(Cell.x + 0.5);\n"
		"float2 P = (float2(fmod(N, Grid.x), floor(N / Grid.x)) + float2(F.x, 1 - F.y)) / Grid;\n"
		"return Texture2DSampleGrad(Tex, TexSampler, P, ddx(At) / Grid, ddy(At) / Grid);"), bWrapU ? TEXT("frac(F.x)") : TEXT("F.x"), bWrapV ? TEXT("frac(F.y)") : TEXT("F.y"));
	auto* Texel = Code(Mat, *Hlsl, CMOT_Float4, { { TEXT("Tex"), Tex }, { TEXT("Grid"), Grid }, { TEXT("Flow"), Flow }, { TEXT("At"), Uv(Mat, 0, -900, 560) },
		{ TEXT("Cell"), Uv(Mat, 1, -900, 640) }, { TEXT("Seconds"), Node<UMaterialExpressionTime>(Mat, -900, 720) } }, -600, 300);

	auto* Tint = Node<UMaterialExpressionVertexColor>(Mat, -900, 0);
	auto* Life = Node<UMaterialExpressionParticleColor>(Mat, -900, 150);
	auto* Alpha = Code(Mat, TEXT("return T.a * A * B;"), CMOT_Float1, { { TEXT("T"), Texel } }, -350, 200);
	for (const auto& In : { TPair<FName, UMaterialExpression*>(TEXT("A"), Tint), TPair<FName, UMaterialExpression*>(TEXT("B"), Life) })
	{
		FCustomInput I; I.InputName = In.Key; I.Input.Connect(4, In.Value); // output 4 = alpha
		Alpha->Inputs.Add(I);
	}
	auto* Rgb = Code(Mat, bAdditive ? TEXT("return T.rgb * Tint.rgb * Life.rgb * A;") : TEXT("return T.rgb * Tint.rgb * Life.rgb;"), CMOT_Float3,
		{ { TEXT("T"), Texel }, { TEXT("Tint"), Tint }, { TEXT("Life"), Life }, { TEXT("A"), Alpha } }, -150, 0);
	UMaterialEditingLibrary::ConnectMaterialProperty(Rgb, TEXT(""), MP_EmissiveColor);
	if (!bAdditive) UMaterialEditingLibrary::ConnectMaterialProperty(Alpha, TEXT(""), MP_Opacity);
	UMaterialEditingLibrary::RecompileMaterial(Mat);
	VfxAssets::Save(Mat);
	return Mat;
}
