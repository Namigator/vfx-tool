// Creating and saving the plugin's assets: shared by every part of the importer.
#pragma once
#include "CoreMinimal.h"

class UStaticMesh;

namespace VfxAssets
{
	bool Save(UObject* Asset);
	/** The static mesh asset to build into: a previous import's mesh, emptied, else a new one. */
	UStaticMesh* OpenStaticMesh(const FString& PackageName, const FString& AssetName);
	/** Builds the mesh description committed to source model 0, registers and saves the asset. */
	void FinishStaticMesh(UStaticMesh* Mesh);
}
