---- MODULE CacheInvalidation ----
EXTENDS Naturals

CONSTANTS Readers, Writers, Design

ASSUME Design \in {"invalidateOnly", "generation"}

NoEntry == 0

VARIABLES db, cache, generation, read, seen, readGeneration, write, wrote, committed

vars == <<db, cache, generation, read, seen, readGeneration, write, wrote, committed>>

Max(a, b) == IF a >= b THEN a ELSE b

TypeOK ==
    /\ db \in Nat \ {0}
    /\ cache \in Nat
    /\ generation \in Nat
    /\ read \in [Readers -> {"idle", "pending", "fetched", "done"}]
    /\ seen \in [Readers -> Nat]
    /\ readGeneration \in [Readers -> Nat]
    /\ write \in [Writers -> {"idle", "started", "applied", "done"}]
    /\ wrote \in [Writers -> Nat]
    /\ committed \in Nat

Init ==
    /\ db = 1
    /\ cache = NoEntry
    /\ generation = 0
    /\ read = [r \in Readers |-> "idle"]
    /\ seen = [r \in Readers |-> 0]
    /\ readGeneration = [r \in Readers |-> 0]
    /\ write = [w \in Writers |-> "idle"]
    /\ wrote = [w \in Writers |-> 0]
    /\ committed = 0

MayStore(r) == Design = "invalidateOnly" \/ readGeneration[r] = generation

Invalidate ==
    /\ cache' = NoEntry
    /\ generation' = generation + 1

ReadHit(r) ==
    /\ read[r] = "idle"
    /\ cache # NoEntry
    /\ read' = [read EXCEPT ![r] = "done"]
    /\ UNCHANGED <<db, cache, generation, seen, readGeneration, write, wrote, committed>>

ReadMiss(r) ==
    /\ read[r] = "idle"
    /\ cache = NoEntry
    /\ read' = [read EXCEPT ![r] = "pending"]
    /\ readGeneration' = [readGeneration EXCEPT ![r] = generation]
    /\ UNCHANGED <<db, cache, generation, seen, write, wrote, committed>>

InnerRead(r) ==
    /\ read[r] = "pending"
    /\ seen' = [seen EXCEPT ![r] = db]
    /\ read' = [read EXCEPT ![r] = "fetched"]
    /\ UNCHANGED <<db, cache, generation, readGeneration, write, wrote, committed>>

ReadAnswered(r) ==
    /\ read[r] = "fetched"
    /\ cache' = IF MayStore(r) THEN seen[r] ELSE cache
    /\ read' = [read EXCEPT ![r] = "done"]
    /\ UNCHANGED <<db, generation, seen, readGeneration, write, wrote, committed>>

WriteStart(w) ==
    /\ write[w] = "idle"
    /\ Invalidate
    /\ write' = [write EXCEPT ![w] = "started"]
    /\ UNCHANGED <<db, read, seen, readGeneration, wrote, committed>>

InnerWrite(w) ==
    /\ write[w] = "started"
    /\ db' = db + 1
    /\ wrote' = [wrote EXCEPT ![w] = db + 1]
    /\ write' = [write EXCEPT ![w] = "applied"]
    /\ UNCHANGED <<cache, generation, read, seen, readGeneration, committed>>

WriteAnswered(w) ==
    /\ write[w] \in {"started", "applied"}
    /\ Invalidate
    /\ committed' = Max(committed, wrote[w])
    /\ write' = [write EXCEPT ![w] = "done"]
    /\ UNCHANGED <<db, read, seen, readGeneration, wrote>>

Next ==
    \/ \E r \in Readers : ReadHit(r) \/ ReadMiss(r) \/ InnerRead(r) \/ ReadAnswered(r)
    \/ \E w \in Writers : WriteStart(w) \/ InnerWrite(w) \/ WriteAnswered(w)

Spec == Init /\ [][Next]_vars

NoStaleEntry == cache = NoEntry \/ cache >= committed

====
