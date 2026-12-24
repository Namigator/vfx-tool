// What drives a Niagara module's input besides a plain value: a curve over some age, a step track over effect time, or a
// formula. Module inputs are named without their "Module." prefix; every setter replaces what drove the input before and
// returns false when the stack has no such thing.
#pragma once
#include "CoreMinimal.h"
#include "NiagaraCommon.h"

class FJsonValue;
class UEdGraphPin;
class UNiagaraNodeFunctionCall;
class UNiagaraNodeOutput;
class UNiagaraScript;

namespace VfxStack
{
	using FTrack = TArray<TSharedPtr<FJsonValue>>;

	UNiagaraNodeOutput* StackOutput(UNiagaraScript* Script, ENiagaraScriptUsage Usage);
	/** The modules of one stack in execution order. */
	TArray<UNiagaraNodeFunctionCall*> OrderedModules(UNiagaraNodeOutput* Output);
	/** The input's override pin, unlinked. */
	UEdGraphPin& InputPin(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type);
	/** The stock "value from curve" dynamic input at ScriptPath, read at IndexParameter; its curve is still to be filled. */
	UNiagaraNodeFunctionCall* CurveInput(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type, const TCHAR* ScriptPath, const TCHAR* IndexParameter);
	/** Vector input over keys [time, [x, y, z]]; key times are multiplied by TimeScale. */
	bool SetVectorCurve(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FTrack& Track, const TCHAR* IndexParameter, double TimeScale);
	/** Vector input over keys [effect tick, [x, y, z]]: read at the system's age, also in emitters that start late. */
	bool SetTickCurve(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FTrack& Track);
	/** Float input that holds each value of [effect tick, value] until the next. */
	bool SetTickSteps(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FTrack& Track);
	/** One HLSL expression of the input's type; it may read "Particles.*", "Engine.*". */
	bool SetFormula(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type, const FString& Hlsl);
}
