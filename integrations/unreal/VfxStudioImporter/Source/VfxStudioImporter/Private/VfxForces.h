// The forces of an IR emitter that Niagara's stock modules do not have: the pull toward a point ("attract"), the swirl
// around an axis ("vortex"), both with the editor's own formulas (src/runtime/particles.ts) and centres that may move, and
// strengths that change over effect time ("forceGain").
#pragma once
#include "CoreMinimal.h"

class FJsonObject;
struct FVersionedNiagaraEmitterData;

namespace VfxForces
{
	/** Adds pull and swirl before the solver. */
	void AddPullAndSwirl(FVersionedNiagaraEmitterData& Data, const FJsonObject& Emitter);
	/** Gravity, drag and noise that change strength: call after their modules have their full values. */
	void ApplyStrengthOverTime(FVersionedNiagaraEmitterData& Data, const FJsonObject& Emitter);
}
