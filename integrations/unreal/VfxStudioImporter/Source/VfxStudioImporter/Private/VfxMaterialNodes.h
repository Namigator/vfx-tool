// Short names for building material graphs in code: one call per node. Shared by the plugin's material builders.
#pragma once
#include "CoreMinimal.h"
#include "AssetToolsModule.h"
#include "IAssetTools.h"
#include "MaterialEditingLibrary.h"
#include "Materials/Material.h"
#include "Materials/MaterialExpressionConstant.h"
#include "Materials/MaterialExpressionCustom.h"
#include "Materials/MaterialExpressionTextureCoordinate.h"

namespace VfxMaterialNodes
{
	template <typename T> T* Node(UMaterial* Mat, int32 X, int32 Y)
	{
		return Cast<T>(UMaterialEditingLibrary::CreateMaterialExpression(Mat, T::StaticClass(), X, Y));
	}

	inline UMaterialExpression* Number(UMaterial* Mat, float Value, int32 X, int32 Y)
	{
		auto* K = Node<UMaterialExpressionConstant>(Mat, X, Y);
		K->R = Value;
		return K;
	}

	inline UMaterialExpression* Uv(UMaterial* Mat, int32 Channel, int32 X, int32 Y)
	{
		auto* T = Node<UMaterialExpressionTextureCoordinate>(Mat, X, Y);
		T->CoordinateIndex = Channel;
		return T;
	}

	inline UMaterialExpressionCustom* Code(UMaterial* Mat, const TCHAR* Hlsl, ECustomMaterialOutputType Out, const TArray<TPair<FName, UMaterialExpression*>>& Inputs, int32 X, int32 Y)
	{
		auto* C = Node<UMaterialExpressionCustom>(Mat, X, Y);
		C->Code = Hlsl; C->OutputType = Out; C->Inputs.Reset();
		for (const auto& In : Inputs) { FCustomInput I; I.InputName = In.Key; I.Input.Expression = In.Value; C->Inputs.Add(I); }
		return C;
	}

	/** The material asset to build into: a previous import's, emptied, else a new one; null when it cannot be made. */
	inline UMaterial* Open(const FString& Folder, const FString& Name)
	{
		UMaterial* Mat = LoadObject<UMaterial>(nullptr, *((Folder / Name) + TEXT(".") + Name), nullptr, LOAD_NoWarn | LOAD_Quiet);
		if (Mat) UMaterialEditingLibrary::DeleteAllMaterialExpressions(Mat);
		else Mat = Cast<UMaterial>(FModuleManager::LoadModuleChecked<FAssetToolsModule>("AssetTools").Get().CreateAsset(Name, Folder, UMaterial::StaticClass(), nullptr));
		return Mat;
	}
}
