---- MODULE UnsyncedQueueTrace ----
EXTENDS UnsyncedQueue, Sequences, UnsyncedQueueTraceData

VARIABLES t, i

traceVars == <<vars, t, i>>

Step(ev) ==
    \/ ev.action = "Enqueue" /\ Enqueue(ev.ent, ev.kind)
    \/ ev.action = "FlushRead" /\ FlushRead /\ [req |-> reqNext, units |-> ev.units] \in net'
    \/ ev.action = "Deliver" /\ \E m \in net : m.req = ev.req /\ Deliver(m)
    \/ ev.action = "DeliverDup" /\ \E m \in net : m.req = ev.req /\ DeliverDup(m)
    \/ ev.action = "DropRequest" /\ \E m \in net : m.req = ev.req /\ DropRequest(m)
    \/ ev.action = "Reject" /\ \E m \in net : m.req = ev.req /\ Reject(m)
    \/ ev.action = "DropResponse" /\ DropResponse
    \/ ev.action = "Timeout" /\ Timeout
    \/ ev.action = "Confirm" /\ Confirm
    \/ ev.action = "RecordFailure" /\ RecordFailure
    \/ ev.action = "DeadLetter" /\ DeadLetter
    \/ ev.action = "Revive" /\ Revive
    \/ ev.action = "ShowRevived" /\ ShowRevived
    \/ ev.action = "Revalidate" /\ Revalidate

Observed(ev) == rows' = ev.rows /\ local' = ev.local /\ server' = ev.server

TraceInit ==
    /\ t \in 1..Len(Traces)
    /\ i = 0
    /\ Init
    /\ local = Traces[t].start

TraceNext ==
    \/ /\ i < Len(Traces[t].steps)
       /\ Step(Traces[t].steps[i + 1])
       /\ Observed(Traces[t].steps[i + 1])
       /\ i' = i + 1
       /\ UNCHANGED t
    \/ /\ i = Len(Traces[t].steps)
       /\ UNCHANGED traceVars

TraceSpec == TraceInit /\ [][TraceNext]_traceVars
====
