#include "VfxAssets.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "Engine/StaticMesh.h"
#include "Misc/PackageName.h"
#include "StaticMeshCompiler.h"
#include "UObject/Package.h"
#include "UObject/SavePackage.h"

DEFINE_LOG_CATEGORY_STATIC(LogVfxAssets, Log, All);

bool VfxAssets::Save(UObject* Asset)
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
	UE_LOG(LogVfxAssets, Warning, TEXT("Save %s -> %s : %s"), *Asset->GetName(), *PackageFileName, bSaved ? TEXT("OK") : TEXT("FAILED"));
	return bSaved;
}

UStaticMesh* VfxAssets::OpenStaticMesh(const FString& PackageName, const FString& AssetName)
{
	// The old package is loaded first because Save's FullyLoad otherwise reads the old file over the mesh just built (a
	// re-import kept the old beams, 2026-12-23).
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

void VfxAssets::FinishStaticMesh(UStaticMesh* Mesh)
{
	Mesh->CommitMeshDescription(0);
	Mesh->Build(true);
	FStaticMeshCompilingManager::Get().FinishCompilation({ Mesh }); // saving while the async build runs crashes
	Mesh->PostEditChange();
	FAssetRegistryModule::AssetCreated(Mesh);
	Save(Mesh);
}
