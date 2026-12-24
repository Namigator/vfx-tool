#include "VfxStackInputs.h"

#include "Dom/JsonValue.h"
#include "EdGraph/EdGraph.h"
#include "EdGraphSchema_Niagara.h"
#include "NiagaraDataInterfaceCurve.h"
#include "NiagaraDataInterfaceVectorCurve.h"
#include "NiagaraGraph.h"
#include "NiagaraNodeCustomHlsl.h"
#include "NiagaraNodeFunctionCall.h"
#include "NiagaraNodeOutput.h"
#include "NiagaraScript.h"
#include "NiagaraScriptSource.h"
#include "ViewModels/Stack/NiagaraParameterHandle.h"
#include "ViewModels/Stack/NiagaraStackGraphUtilities.h"

DEFINE_LOG_CATEGORY_STATIC(LogVfxStack, Log, All);

namespace VfxStack
{
	namespace
	{
		const TCHAR* EffectAge = TEXT("Engine.System.Age");

		UEdGraphPin* MapInput(const UEdGraphNode* Node)
		{
			for (UEdGraphPin* Pin : Node->Pins)
				if (Pin->Direction == EGPD_Input && Pin->PinType.PinSubCategoryObject == FNiagaraTypeDefinition::GetParameterMapStruct()) return Pin;
			return nullptr;
		}

		template <class TCurve>
		TCurve* CurveData(UNiagaraNodeFunctionCall* Dyn, const TCHAR* Pin)
		{
			UNiagaraDataInterface* DI = nullptr;
			if (Dyn) FNiagaraStackGraphUtilities::SetDataInterfaceValueForFunctionInput(InputPin(Dyn, Pin, FNiagaraTypeDefinition(TCurve::StaticClass())), TCurve::StaticClass(), TEXT("Track"), DI);
			return Cast<TCurve>(DI);
		}
	}

	UNiagaraNodeOutput* StackOutput(UNiagaraScript* Script, ENiagaraScriptUsage Usage)
	{
		UNiagaraScriptSource* Src = Script ? Cast<UNiagaraScriptSource>(Script->GetLatestSource()) : nullptr;
		return Src && Src->NodeGraph ? Src->NodeGraph->FindEquivalentOutputNode(Usage, Script->GetUsageId()) : nullptr;
	}

	// Walks the parameter-map chain back from the output node: the engine's GetOrderedModuleNodes is not exported.
	TArray<UNiagaraNodeFunctionCall*> OrderedModules(UNiagaraNodeOutput* Output)
	{
		TArray<UNiagaraNodeFunctionCall*> Out;
		UEdGraphNode* Node = Output;
		for (int32 Guard = 0; Node && Guard < 256; Guard++)
		{
			const UEdGraphPin* MapIn = MapInput(Node);
			Node = MapIn && MapIn->LinkedTo.Num() ? MapIn->LinkedTo[0]->GetOwningNode() : nullptr;
			if (UNiagaraNodeFunctionCall* Fn = Cast<UNiagaraNodeFunctionCall>(Node)) Out.Insert(Fn, 0);
		}
		return Out;
	}

	UEdGraphPin& InputPin(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type)
	{
		const auto Handle = FNiagaraParameterHandle::CreateAliasedModuleParameterHandle(FNiagaraParameterHandle::CreateModuleParameterHandle(FName(Input)), Fn);
		UEdGraphPin& Pin = FNiagaraStackGraphUtilities::GetOrCreateStackFunctionInputOverridePin(*Fn, Handle, Type, FGuid(), FGuid());
		if (Pin.LinkedTo.Num()) Pin.BreakAllPinLinks();
		return Pin;
	}

	UNiagaraNodeFunctionCall* CurveInput(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type, const TCHAR* ScriptPath, const TCHAR* IndexParameter)
	{
		UNiagaraScript* Script = LoadObject<UNiagaraScript>(nullptr, ScriptPath);
		if (!Fn || !Script) return nullptr;
		UNiagaraNodeFunctionCall* Dyn = nullptr;
		FNiagaraStackGraphUtilities::SetDynamicInputForFunctionInput(InputPin(Fn, Input, Type), Script, Dyn);
		if (Dyn)
		{
			const auto F = FNiagaraTypeDefinition::GetFloatDef();
			TSet<FNiagaraVariableBase> Known;
			const FNiagaraVariableBase Index(F, FName(IndexParameter));
			Known.Add(Index);
			FNiagaraStackGraphUtilities::SetLinkedParameterValueForFunctionInput(InputPin(Dyn, TEXT("CurveIndex"), F), Index, Known);
		}
		return Dyn;
	}

	bool SetVectorCurve(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FTrack& Track, const TCHAR* IndexParameter, double TimeScale)
	{
		auto* Dyn = CurveInput(Fn, Input, FNiagaraTypeDefinition::GetVec3Def(), TEXT("/Niagara/DynamicInputs/ValueFromCurve/VectorFromCurve.VectorFromCurve"), IndexParameter);
		auto* Curve = CurveData<UNiagaraDataInterfaceVectorCurve>(Dyn, TEXT("VectorCurve"));
		if (!Curve) return false;
		Curve->Modify(); Curve->XCurve.Reset(); Curve->YCurve.Reset(); Curve->ZCurve.Reset();
		for (const auto& V : Track)
		{
			const auto& Pair = V->AsArray();
			if (Pair.Num() != 2 || Pair[1]->AsArray().Num() < 3) continue;
			const float Time = (float)(Pair[0]->AsNumber() * TimeScale);
			const auto& At = Pair[1]->AsArray();
			Curve->XCurve.SetKeyInterpMode(Curve->XCurve.AddKey(Time, At[0]->AsNumber()), RCIM_Linear);
			Curve->YCurve.SetKeyInterpMode(Curve->YCurve.AddKey(Time, At[1]->AsNumber()), RCIM_Linear);
			Curve->ZCurve.SetKeyInterpMode(Curve->ZCurve.AddKey(Time, At[2]->AsNumber()), RCIM_Linear);
		}
		Curve->UpdateLUT();
		return true;
	}

	bool SetTickCurve(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FTrack& Track)
	{
		return SetVectorCurve(Fn, Input, Track, EffectAge, 1.0 / 60.0);
	}

	bool SetTickSteps(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FTrack& Track)
	{
		auto* Dyn = CurveInput(Fn, Input, FNiagaraTypeDefinition::GetFloatDef(), TEXT("/Niagara/DynamicInputs/ValueFromCurve/FloatFromCurve.FloatFromCurve"), EffectAge);
		auto* Curve = CurveData<UNiagaraDataInterfaceCurve>(Dyn, TEXT("FloatCurve"));
		if (!Curve) return false;
		Curve->Modify(); Curve->Curve.Reset();
		// The lookup table blends neighbouring samples, which turns a step of a long effect into a ramp.
		Curve->bUseLUT = false;
		for (const auto& V : Track)
		{
			const auto& Pair = V->AsArray();
			// Half a tick early: the age is a sum of rounded frame times and may fall just short of the tick.
			if (Pair.Num() == 2) Curve->Curve.SetKeyInterpMode(Curve->Curve.AddKey((float)((Pair[0]->AsNumber() - 0.5) / 60.0), Pair[1]->AsNumber()), RCIM_Constant);
		}
		Curve->UpdateLUT();
		UE_LOG(LogVfxStack, Display, TEXT("    %s.%s = %d steps over effect time"), *Fn->GetFunctionName(), Input, Track.Num());
		return true;
	}

	// The engine's SetCustomExpressionForFunctionInput and the node's own setters are not exported: the node gets its pins
	// from a signature (like any function node without a script) and its text through reflection.
	bool SetFormula(UNiagaraNodeFunctionCall* Fn, const TCHAR* Input, const FNiagaraTypeDefinition& Type, const FString& Hlsl)
	{
		const FStrProperty* Text = FindFProperty<FStrProperty>(UNiagaraNodeCustomHlsl::StaticClass(), TEXT("CustomHlsl"));
		if (!Fn || !Text) return false;
		UEdGraphPin& Target = InputPin(Fn, Input, Type);
		UEdGraphNode* Overrides = Target.GetOwningNode();
		UEdGraphPin* Before = MapInput(Overrides);
		if (!Before || !Before->LinkedTo.Num()) return false;

		FGraphNodeCreator<UNiagaraNodeCustomHlsl> Creator(*Overrides->GetGraph());
		UNiagaraNodeCustomHlsl* Node = Creator.CreateNode();
		Node->Signature.Name = TEXT("Custom Hlsl");
		Node->Signature.Inputs = { FNiagaraVariable(FNiagaraTypeDefinition::GetParameterMapDef(), TEXT("Map")) };
		Node->Signature.Outputs = { FNiagaraVariable(Type, TEXT("CustomHLSLOutput")) };
		Node->ScriptUsage = ENiagaraScriptUsage::DynamicInput;
		Text->SetPropertyValue_InContainer(Node, Hlsl);
		Creator.Finalize();

		UEdGraphPin* Map = MapInput(Node);
		UEdGraphPin* Value = Node->FindPin(TEXT("CustomHLSLOutput"), EGPD_Output);
		if (!Map || !Value) { UE_LOG(LogVfxStack, Error, TEXT("    formula node for %s has no pins"), Input); return false; }
		Map->MakeLinkTo(Before->LinkedTo[0]);
		Value->MakeLinkTo(&Target);
		UE_LOG(LogVfxStack, Display, TEXT("    %s.%s = %s"), *Fn->GetFunctionName(), Input, *Hlsl);
		return true;
	}
}
