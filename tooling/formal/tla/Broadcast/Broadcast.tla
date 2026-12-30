---- MODULE Broadcast ----
EXTENDS Integers, FiniteSets

CONSTANTS Tabs, MaxTime, MaxCommits, MaxSubscribes, EpochClock

Closed == -1

VARIABLES wall, origin, listening, createdAt, subStep, step, committed, inflight, seen, duplicated, subscribes

tabVars == <<origin, listening, createdAt, subStep, subscribes>>
channelVars == <<committed, inflight, seen, duplicated>>
vars == <<wall, step, tabVars, channelVars>>

Clock(t) == IF EpochClock THEN wall ELSE wall - origin[t]
IsOpen(t) == origin[t] # Closed

TypeOK ==
    /\ wall \in 0..MaxTime
    /\ origin \in [Tabs -> -1..MaxTime]
    /\ listening \in [Tabs -> BOOLEAN]
    /\ createdAt \in [Tabs -> Int]
    /\ subStep \in [Tabs -> Nat]
    /\ committed \subseteq [id : Nat, step : Nat]
    /\ inflight \subseteq [to : Tabs, id : Nat, ts : Int]
    /\ seen \in [Tabs -> SUBSET Nat]
    /\ duplicated \in BOOLEAN

Init ==
    /\ wall = 0
    /\ step = 0
    /\ origin = [t \in Tabs |-> Closed]
    /\ listening = [t \in Tabs |-> FALSE]
    /\ createdAt = [t \in Tabs |-> 0]
    /\ subStep = [t \in Tabs |-> 0]
    /\ subscribes = 0
    /\ committed = {}
    /\ inflight = {}
    /\ seen = [t \in Tabs |-> {}]
    /\ duplicated = FALSE

Tick ==
    /\ wall < MaxTime
    /\ wall' = wall + 1
    /\ UNCHANGED <<step, tabVars, channelVars>>

OpenTab(t) ==
    /\ ~IsOpen(t)
    /\ origin' = [origin EXCEPT ![t] = wall]
    /\ UNCHANGED <<wall, step, listening, createdAt, subStep, subscribes, channelVars>>

Subscribe(t) ==
    /\ IsOpen(t)
    /\ ~listening[t]
    /\ subscribes < MaxSubscribes
    /\ listening' = [listening EXCEPT ![t] = TRUE]
    /\ createdAt' = [createdAt EXCEPT ![t] = Clock(t)]
    /\ subStep' = [subStep EXCEPT ![t] = step + 1]
    /\ step' = step + 1
    /\ seen' = [seen EXCEPT ![t] = {}]
    /\ subscribes' = subscribes + 1
    /\ UNCHANGED <<wall, origin, committed, inflight, duplicated>>

Unsubscribe(t) ==
    /\ listening[t]
    /\ listening' = [listening EXCEPT ![t] = FALSE]
    /\ UNCHANGED <<wall, step, origin, createdAt, subStep, subscribes, channelVars>>

Commit(t) ==
    /\ IsOpen(t)
    /\ Cardinality(committed) < MaxCommits
    /\ LET id == Cardinality(committed) + 1 IN
        /\ committed' = committed \cup {[id |-> id, step |-> step + 1]}
        /\ inflight' = inflight \cup {[to |-> r, id |-> id, ts |-> Clock(t)] : r \in {r \in Tabs : IsOpen(r)}}
    /\ step' = step + 1
    /\ UNCHANGED <<wall, tabVars, seen, duplicated>>

Accepts(m) == listening[m.to] /\ m.ts >= createdAt[m.to]

Deliver(m) ==
    /\ m \in inflight
    /\ inflight' = inflight \ {m}
    /\ seen' = IF Accepts(m) THEN [seen EXCEPT ![m.to] = @ \cup {m.id}] ELSE seen
    /\ duplicated' = (duplicated \/ (Accepts(m) /\ m.id \in seen[m.to]))
    /\ UNCHANGED <<wall, step, tabVars, committed>>

Next ==
    \/ Tick
    \/ \E t \in Tabs : OpenTab(t) \/ Subscribe(t) \/ Unsubscribe(t) \/ Commit(t)
    \/ \E m \in inflight : Deliver(m)

Spec == Init /\ [][Next]_vars /\ WF_vars(\E m \in inflight : Deliver(m))

InFlight(t, id) == \E m \in inflight : m.to = t /\ m.id = id
Owed(t) == {c \in committed : c.step > subStep[t]}

ExactlyOnce == ~duplicated

NoneMissed ==
    \A t \in Tabs : listening[t] => \A c \in Owed(t) : InFlight(t, c.id) \/ c.id \in seen[t]

AllSeen == \A t \in Tabs : listening[t] => \A c \in Owed(t) : c.id \in seen[t]

Converge == <>[]AllSeen
====
