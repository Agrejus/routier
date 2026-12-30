---- MODULE SyncEngine ----
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS Events, Mirrors, Timeouts, OrderedMirrors

None == "none"
Settled == {"ok", "err", "timeout"}

VARIABLES afterAll, surface, caller, source, srcVal, mstate, applied, mval, order

modeVars == <<afterAll, surface>>
vars == <<modeVars, caller, source, srcVal, mstate, applied, mval, order>>

TypeOK ==
    /\ afterAll \in BOOLEAN
    /\ surface \in BOOLEAN
    /\ caller \in [Events -> {"idle", "waiting", "success", "error"}]
    /\ source \in [Events -> {"idle", "calling", "ok", "err"}]
    /\ srcVal \in Events \cup {None}
    /\ mstate \in [Events -> [Mirrors -> {"idle", "queued", "calling", "ok", "err", "timeout"}]]
    /\ applied \in [Events -> [Mirrors -> BOOLEAN]]
    /\ mval \in [Mirrors -> Events \cup {None}]

Init ==
    /\ afterAll \in BOOLEAN
    /\ surface \in BOOLEAN
    /\ caller = [e \in Events |-> "idle"]
    /\ source = [e \in Events |-> "idle"]
    /\ srcVal = None
    /\ mstate = [e \in Events |-> [m \in Mirrors |-> "idle"]]
    /\ applied = [e \in Events |-> [m \in Mirrors |-> FALSE]]
    /\ mval = [m \in Mirrors |-> None]
    /\ order = <<>>

Persist(e) ==
    /\ caller[e] = "idle"
    /\ caller' = [caller EXCEPT ![e] = "waiting"]
    /\ source' = [source EXCEPT ![e] = "calling"]
    /\ UNCHANGED <<modeVars, srcVal, mstate, applied, mval, order>>

SourceOk(e) ==
    /\ source[e] = "calling"
    /\ source' = [source EXCEPT ![e] = "ok"]
    /\ srcVal' = e
    /\ mstate' = [mstate EXCEPT ![e] = [m \in Mirrors |-> "queued"]]
    /\ order' = Append(order, e)
    /\ caller' = IF afterAll THEN caller ELSE [caller EXCEPT ![e] = "success"]
    /\ UNCHANGED <<modeVars, applied, mval>>

SourceErr(e) ==
    /\ source[e] = "calling"
    /\ source' = [source EXCEPT ![e] = "err"]
    /\ caller' = [caller EXCEPT ![e] = "error"]
    /\ UNCHANGED <<modeVars, srcVal, mstate, applied, mval, order>>

Earlier(e) == {order[i] : i \in {j \in 1..Len(order) : \E k \in 1..Len(order) : order[k] = e /\ j < k}}

Begin(e, m) ==
    /\ mstate[e][m] = "queued"
    /\ OrderedMirrors => \A f \in Earlier(e) : mstate[f][m] \in Settled
    /\ mstate' = [mstate EXCEPT ![e][m] = "calling"]
    /\ UNCHANGED <<modeVars, caller, source, srcVal, applied, mval, order>>

MirrorApply(e, m) ==
    /\ mstate[e][m] \in {"calling", "err", "timeout"}
    /\ ~applied[e][m]
    /\ applied' = [applied EXCEPT ![e][m] = TRUE]
    /\ mval' = [mval EXCEPT ![m] = e]
    /\ UNCHANGED <<modeVars, caller, source, srcVal, mstate, order>>

Report(e, m, outcome) ==
    /\ mstate[e][m] = "calling"
    /\ mstate' = [mstate EXCEPT ![e][m] = outcome]
    /\ UNCHANGED <<modeVars, caller, source, srcVal, applied, mval, order>>

MirrorOk(e, m) == applied[e][m] /\ Report(e, m, "ok")
MirrorErr(e, m) == Report(e, m, "err")
MirrorTimeout(e, m) == Timeouts /\ Report(e, m, "timeout")

Answer(e) ==
    /\ afterAll
    /\ caller[e] = "waiting"
    /\ source[e] = "ok"
    /\ \A m \in Mirrors : mstate[e][m] \in Settled
    /\ caller' = [caller EXCEPT ![e] = IF surface /\ \E m \in Mirrors : mstate[e][m] # "ok" THEN "error" ELSE "success"]
    /\ UNCHANGED <<modeVars, source, srcVal, mstate, applied, mval, order>>

Next ==
    \/ \E e \in Events : Persist(e) \/ SourceOk(e) \/ SourceErr(e) \/ Answer(e)
    \/ \E e \in Events, m \in Mirrors :
        Begin(e, m) \/ MirrorApply(e, m) \/ MirrorOk(e, m) \/ MirrorErr(e, m) \/ MirrorTimeout(e, m)

Fairness ==
    /\ \A e \in Events : WF_vars(SourceOk(e) \/ SourceErr(e)) /\ WF_vars(Answer(e))
    /\ \A e \in Events, m \in Mirrors : WF_vars(Begin(e, m)) /\ WF_vars(MirrorTimeout(e, m))

Spec == Init /\ [][Next]_vars /\ Fairness

AckAfterAllSettled == afterAll => \A e \in Events : caller[e] = "success" => \A m \in Mirrors : mstate[e][m] \in Settled

AckAfterAllApplied == (afterAll /\ surface) => \A e \in Events : caller[e] = "success" => \A m \in Mirrors : applied[e][m]

ErrorNamesAFailedMirror ==
    (afterAll /\ surface) =>
        \A e \in Events : (caller[e] = "error" /\ source[e] = "ok") => \E m \in Mirrors : mstate[e][m] \in {"err", "timeout"}

EveryMirrorOk == \A e \in Events : source[e] # "calling" /\ (source[e] = "ok" => \A m \in Mirrors : mstate[e][m] = "ok")

MirrorsConverge == EveryMirrorOk => \A m \in Mirrors : mval[m] = srcVal

Answered == \A e \in Events : caller[e] = "waiting" ~> caller[e] \in {"success", "error"}
====
