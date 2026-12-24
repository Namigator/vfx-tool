#include "VfxForces.h"
#include "VfxStackInputs.h"

#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "NiagaraEmitter.h"
#include "NiagaraNodeAssignment.h"
#include "NiagaraNodeFunctionCall.h"
#include "NiagaraNodeOutput.h"
#include "NiagaraScript.h"
#include "ViewModels/Stack/NiagaraStackGraphUtilities.h"

DEFINE_LOG_CATEGORY_STATIC(LogVfxForces, Log, All);

namespace
{
	const FNiagaraTypeDefinition& V3() { return FNiagaraTypeDefinition::GetVec3Def(); }
	const FNiagaraTypeDefinition& F1() { return FNiagaraTypeDefinition::GetFloatDef(); }

	FString Hlsl3(const FJsonObject& O, const TCHAR* Field)
	{
		const auto& A = O.GetArrayField(Field);
		return FString::Printf(TEXT("float3(%f, %f, %f)"), A[0]->AsNumber(), A[1]->AsNumber(), A[2]->AsNumber());
	}

	/** One emitter's update stack: moving values are set first, forces go in just before the solver. */
	struct FUpdate
	{
		UNiagaraNodeOutput* Output;
		const FJsonObject& Emitter;
		bool bLocalSpace;

		int32 Solver() const
		{
			return VfxStack::OrderedModules(Output).IndexOfByPredicate([](UNiagaraNodeFunctionCall* Fn) { return Fn->GetFunctionName().Contains(TEXT("SolveForcesAndVelocity")); });
		}

		UNiagaraNodeFunctionCall* Setter(const TCHAR* Name, const FNiagaraTypeDefinition& Type, int32 At) const
		{
			return FNiagaraStackGraphUtilities::AddParameterModuleToStack({ FNiagaraVariable(Type, Name) }, *Output, At, { Type == V3() ? TEXT("0.0,0.0,0.0") : TEXT("0.0") });
		}

		/** A point or axis as HLSL: its fixed value, or the attribute Name that follows its track. */
		FString Moving(const FJsonObject& Force, const TCHAR* Field, const TCHAR* TrackField, const TCHAR* Name) const
		{
			const VfxStack::FTrack* Track = nullptr;
			const bool bMoves = Force.TryGetArrayField(TrackField, Track) && Track->Num() > 1;
			return bMoves && VfxStack::SetTickCurve(Setter(Name, V3(), 0), Name, *Track) ? FString(Name) : Hlsl3(Force, Field);
		}

		/** The force's strength factor as HLSL, 1 when it stays the same. */
		FString Gain(const TCHAR* Force) const
		{
			const TSharedPtr<FJsonObject>* Gains = nullptr;
			const VfxStack::FTrack* Track = nullptr;
			if (!Emitter.TryGetObjectField(TEXT("forceGain"), Gains) || !(*Gains)->TryGetArrayField(Force, Track)) return TEXT("1.0");
			const FString Name = FString(TEXT("Particles.VfxGain_")) + Force;
			return VfxStack::SetTickSteps(Setter(*Name, F1(), 0), *Name, *Track) ? Name : FString(TEXT("1.0"));
		}

		// Positions of the effect are relative to its component; a world-space emitter's particles are not.
		FString Point(const FString& P) const { return bLocalSpace ? P : FString::Printf(TEXT("mul(float4(%s, 1.0), Engine.Owner.SystemLocalToWorld).xyz"), *P); }
		FString Axis(const FString& A) const { return bLocalSpace ? A : FString::Printf(TEXT("normalize(mul(float4(%s, 0.0), Engine.Owner.SystemLocalToWorld).xyz)"), *A); }
	};

	/** Constant pull that eases off inside the soft radius; particles inside the kill radius die. */
	FString Pull(const FUpdate& U, const FJsonObject& A)
	{
		const FString R = FString::Printf(TEXT("(Particles.Position - %s)"), *U.Point(U.Moving(A, TEXT("positionCm"), TEXT("track"), TEXT("Particles.VfxPullAt"))));
		double Kill = 0.0, Soft = 1.0;
		A.TryGetNumberField(TEXT("softRadiusCm"), Soft);
		if (A.TryGetNumberField(TEXT("killRadiusCm"), Kill) && Kill > 0.0)
		{
			UNiagaraScript* Module = LoadObject<UNiagaraScript>(nullptr, TEXT("/Niagara/Modules/Update/Lifetime/KillParticles.KillParticles"));
			UNiagaraNodeFunctionCall* Fn = Module ? FNiagaraStackGraphUtilities::AddScriptModuleToStack(Module, *U.Output, U.Solver()) : nullptr;
			if (!VfxStack::SetFormula(Fn, TEXT("Kill Particles"), FNiagaraTypeDefinition::GetBoolDef(), FString::Printf(TEXT("length(%s) < %f"), *R, Kill)))
				UE_LOG(LogVfxForces, Warning, TEXT("    particles that reach the centre do not die"));
		}
		return FString::Printf(TEXT("(%f * %s * %s / sqrt(dot(%s, %s) + %f))"), -A.GetNumberField(TEXT("strengthCmS2")), *U.Gain(TEXT("attract")), *R, *R, *R, FMath::Max(Soft * Soft, 1e-4));
	}

	/** Around the axis, plus toward it, fading with the distance from it. */
	FString Swirl(const FUpdate& U, const FJsonObject& S)
	{
		const FString R = FString::Printf(TEXT("(Particles.Position - %s)"), *U.Point(U.Moving(S, TEXT("positionCm"), TEXT("track"), TEXT("Particles.VfxSwirlAt"))));
		const FString N = U.Axis(U.Moving(S, TEXT("axis"), TEXT("axisTrack"), TEXT("Particles.VfxSwirlAxis")));
		const FString Q = FString::Printf(TEXT("(%s - %s * dot(%s, %s))"), *R, *N, *R, *N), L = FString::Printf(TEXT("max(length(%s), 0.0001)"), *Q);
		double Inward = 0.0, Falloff = 100.0;
		S.TryGetNumberField(TEXT("inwardCmS2"), Inward);
		S.TryGetNumberField(TEXT("falloffCm"), Falloff);
		// The tangential part is negated: the editor's cross product turns the other way in Unreal's left-handed axes.
		return FString::Printf(TEXT("(%s * exp(-%s / %f) * (%f * cross(%s, %s) + %f * %s) / %s)"), *U.Gain(TEXT("vortex")), *L, FMath::Max(1.0, Falloff),
			-S.GetNumberField(TEXT("strengthCmS2")), *N, *Q, -Inward, *Q, *L);
	}
}

namespace VfxForces
{
	void AddPullAndSwirl(FVersionedNiagaraEmitterData& Data, const FJsonObject& Emitter)
	{
		const FUpdate U{ VfxStack::StackOutput(Data.UpdateScriptProps.Script, ENiagaraScriptUsage::ParticleUpdateScript), Emitter, (bool)Data.bLocalSpace };
		const TSharedPtr<FJsonObject>*A = nullptr, *S = nullptr;
		TArray<FString> Parts;
		if (!U.Output) return;
		if (Emitter.TryGetObjectField(TEXT("attract"), A)) Parts.Add(Pull(U, **A));
		if (Emitter.TryGetObjectField(TEXT("vortex"), S)) Parts.Add(Swirl(U, **S));
		if (!Parts.Num()) return;
		// Straight into the velocity before the solver, which then applies drag and moves the particle, as the editor does.
		const TCHAR* Velocity = TEXT("Particles.Velocity");
		if (!VfxStack::SetFormula(U.Setter(Velocity, V3(), U.Solver()), Velocity, V3(), FString::Printf(TEXT("Particles.Velocity + Engine.DeltaTime * (%s)"), *FString::Join(Parts, TEXT(" + ")))))
			UE_LOG(LogVfxForces, Error, TEXT("    pull and swirl could not be set"));
	}

	void ApplyStrengthOverTime(FVersionedNiagaraEmitterData& Data, const FJsonObject& Emitter)
	{
		const FUpdate U{ VfxStack::StackOutput(Data.UpdateScriptProps.Script, ENiagaraScriptUsage::ParticleUpdateScript), Emitter, (bool)Data.bLocalSpace };
		const TSharedPtr<FJsonObject>*Gains = nullptr, *Noise = nullptr;
		if (!U.Output || !Emitter.TryGetObjectField(TEXT("forceGain"), Gains)) return;
		const auto Scale = [&](const TCHAR* Force, const TCHAR* Module, const TCHAR* Input, const FNiagaraTypeDefinition& Type, const FString& Full)
		{
			if (!(*Gains)->HasField(Force)) return;
			const FString Gain = U.Gain(Force);
			UNiagaraNodeFunctionCall* const* Fn = VfxStack::OrderedModules(U.Output).FindByPredicate([&](UNiagaraNodeFunctionCall* M) { return M->GetFunctionName().Contains(Module); });
			if (!Fn || !VfxStack::SetFormula(*Fn, Input, Type, FString::Printf(TEXT("%s * %s"), *Full, *Gain)))
				UE_LOG(LogVfxForces, Warning, TEXT("    %s stays at full strength"), Force);
		};
		Scale(TEXT("gravity"), TEXT("GravityForce"), TEXT("Gravity"), V3(), Hlsl3(Emitter, TEXT("acceleration")));
		Scale(TEXT("drag"), TEXT("Drag"), TEXT("Drag"), F1(), FString::Printf(TEXT("%f"), Emitter.GetNumberField(TEXT("drag"))));
		if (Emitter.TryGetObjectField(TEXT("noise"), Noise)) Scale(TEXT("noise"), TEXT("CurlNoiseForce"), TEXT("Noise Strength"), F1(), FString::Printf(TEXT("%f"), (*Noise)->GetNumberField(TEXT("amplitudeCmS2"))));
	}
}
