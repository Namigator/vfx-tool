// The material of a beam or trail that wears a picture (IR ribbon `textureFile` without `crossSection`).
// The strip's mesh gives: UV0 = (along, across) with "along" 0..1, or in repeats when the picture tiles; UV1.x = the cell of
// its sheet; vertex colour and alpha = tint and fades. The particle colour carries brightness and the opacity over time.
#pragma once
#include "CoreMinimal.h"

class FJsonObject;
class UMaterialInterface;
class UTexture2D;

namespace VfxStripPicture
{
	/** Saved under DestRoot/_Materials; null when the asset cannot be made. */
	UMaterialInterface* CreateMaterial(const FString& DestRoot, const TSharedPtr<FJsonObject>& Ribbon, UTexture2D* Picture);
}
