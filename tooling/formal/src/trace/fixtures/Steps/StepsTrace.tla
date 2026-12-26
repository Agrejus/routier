---- MODULE StepsTrace ----
EXTENDS Steps, Sequences, StepsTraceData
VARIABLES t, i
traceVars == <<count, t, i>>
Step(ev) == \/ ev.action = "Up" /\ Up
            \/ ev.action = "Down" /\ Down
TraceInit == t \in 1..Len(Traces) /\ i = 0 /\ Init
TraceNext ==
    \/ /\ i < Len(Traces[t])
       /\ Step(Traces[t][i + 1])
       /\ count' = Traces[t][i + 1].count
       /\ i' = i + 1
       /\ UNCHANGED t
    \/ /\ i = Len(Traces[t])
       /\ UNCHANGED traceVars
====
