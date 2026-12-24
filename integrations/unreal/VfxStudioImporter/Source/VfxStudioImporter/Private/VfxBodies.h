// Baked 3D objects of an export (IR `bodies`): things that ride a path, bend like paper or cloth, wear a picture, or are
// imported models. One static mesh holds every moment; its material shows the one matching the particle's age.
#pragma once
#include "CoreMinimal.h"

class FJsonObject;
class UMaterialInterface;
class UStaticMesh;
class UTexture2D;

namespace VfxBodies
{
	/** The layer's material, saved under DestRoot/_Materials. Picture may be null. */
	UMaterialInterface* CreateMaterial(const FString& DestRoot, const TSharedPtr<FJsonObject>& Body, UTexture2D* Picture);
	/** The mesh from the package's vertex file (format: src/export/unreal/bodyFrames.ts); null when unreadable. */
	UStaticMesh* BuildMesh(const FString& File, const FString& DestRoot, const FString& AssetName, UMaterialInterface* Material);
}
