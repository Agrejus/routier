---- MODULE UnsyncedQueue ----
EXTENDS Integers, FiniteSets

CONSTANTS Entities, MaxWrites, MaxFaults, MaxRejects, StaleDelivery, Supersede, CoverDead

Kinds == {"add", "update", "remove"}
Absent == -1
NoIntent == [seq |-> 0, kind |-> "none"]
Idle == [state |-> "idle", req |-> 0, snap |-> {}]

VARIABLES rows, local, server, seen, net, flusher, resp, seqNext, reqNext, faults, rejects, intent, reviving

queueVars == <<rows, reviving>>
clientVars == <<local, intent, seqNext>>
serverVars == <<server, seen>>
wireVars == <<net, flusher, resp, reqNext, faults, rejects>>
vars == <<queueVars, clientVars, serverVars, wireVars>>

Row == [ent : Entities, kind : Kinds, seq : Nat, dead : BOOLEAN, covers : SUBSET Nat]
Unit == [ent : Entities, kind : Kinds, op : Nat, covers : SUBSET Nat]

TypeOK ==
    /\ rows \subseteq Row
    /\ reviving \subseteq Entities
    /\ local \in [Entities -> Int]
    /\ server \in [Entities -> Int]
    /\ seen \subseteq Nat
    /\ \A m \in net : m.req \in Nat /\ m.units \subseteq Unit
    /\ flusher.state \in {"idle", "waiting"}
    /\ resp \in {"none", "ok", "fail", "rejected"}

SameRow(r, s) == r.ent = s.ent /\ r.kind = s.kind /\ r.seq = s.seq
InSnap(r, snap) == \E s \in snap : SameRow(r, s)
Pending(e) == \E r \in rows : r.ent = e /\ ~r.dead
HasDead(e) == \E r \in rows : r.ent = e /\ r.dead

Group(snap, e) == {r \in snap : r.ent = e}
Newest(g) == CHOOSE r \in g : \A q \in g : q.seq <= r.seq
UnitKind(g) ==
    IF Newest(g).kind = "remove" THEN "remove"
    ELSE IF \E q \in g : q.kind = "add" THEN "add"
    ELSE Newest(g).kind
GroupCovers(g) ==
    IF Supersede
    THEN (UNION {r.covers \cup {r.seq} : r \in g}) \ {Newest(g).seq}
    ELSE {}
RetiredDead(snap, e) == {d \in rows : d.dead /\ d.ent = e /\ d.seq <= Newest(Group(snap, e)).seq}
DeadCovers(snap, e) ==
    IF Supersede /\ CoverDead
    THEN UNION {d.covers \cup {d.seq} : d \in RetiredDead(snap, e)}
    ELSE {}
UnitOf(snap, e) ==
    [ent |-> e, kind |-> UnitKind(Group(snap, e)), op |-> Newest(Group(snap, e)).seq, covers |-> GroupCovers(Group(snap, e)) \cup DeadCovers(snap, e)]
Units(snap) == {UnitOf(snap, e) : e \in {r.ent : r \in snap}}
RowValue(r) == IF r.kind = "remove" THEN Absent ELSE r.seq
PendingRows == {r \in rows : ~r.dead}

Current(m) == flusher.state = "waiting" /\ m.req = flusher.req
Answer(m, status) == IF Current(m) /\ resp = "none" THEN status ELSE resp

ApplyUnit(u) == IF u.kind = "remove" THEN Absent ELSE u.op
Covered(m) == UNION {u.covers : u \in m.units}
Fresh(m) == {u \in m.units : u.op \notin seen \cup Covered(m)}
ServerApply(m) ==
    /\ server' = [e \in Entities |->
            IF \E u \in Fresh(m) : u.ent = e
            THEN ApplyUnit(CHOOSE u \in Fresh(m) : u.ent = e)
            ELSE server[e]]
    /\ seen' = seen \cup Covered(m) \cup {u.op : u \in Fresh(m)}

Init ==
    /\ \E start \in [Entities -> {Absent, 0}] : local = start /\ server = start
    /\ rows = {}
    /\ reviving = {}
    /\ intent = [e \in Entities |-> NoIntent]
    /\ seqNext = 1
    /\ seen = {}
    /\ net = {}
    /\ flusher = Idle
    /\ resp = "none"
    /\ reqNext = 1
    /\ faults = 0
    /\ rejects = 0

KindAllowed(e, k) == IF k = "add" THEN local[e] = Absent ELSE local[e] # Absent

Replaced(e, k) == {r \in rows : r.ent = e /\ r.kind = k}
Inherited(e, k) == IF Supersede THEN UNION {r.covers \cup {r.seq} : r \in Replaced(e, k)} ELSE {}

Enqueue(e, k) ==
    /\ seqNext <= MaxWrites
    /\ KindAllowed(e, k)
    /\ rows' = (rows \ Replaced(e, k)) \cup {[ent |-> e, kind |-> k, seq |-> seqNext, dead |-> FALSE, covers |-> Inherited(e, k)]}
    /\ local' = [local EXCEPT ![e] = IF k = "remove" THEN Absent ELSE seqNext]
    /\ intent' = [intent EXCEPT ![e] = [seq |-> seqNext, kind |-> k]]
    /\ seqNext' = seqNext + 1
    /\ UNCHANGED <<reviving, serverVars, wireVars>>

FlushRead ==
    /\ flusher.state = "idle"
    /\ PendingRows # {}
    /\ flusher' = [state |-> "waiting", req |-> reqNext, snap |-> PendingRows]
    /\ net' = net \cup {[req |-> reqNext, units |-> Units(PendingRows)]}
    /\ reqNext' = reqNext + 1
    /\ UNCHANGED <<queueVars, clientVars, serverVars, resp, faults, rejects>>

Deliver(m) ==
    /\ m \in net
    /\ net' = net \ {m}
    /\ ServerApply(m)
    /\ resp' = Answer(m, "ok")
    /\ UNCHANGED <<queueVars, clientVars, flusher, reqNext, faults, rejects>>

DeliverDup(m) ==
    /\ faults < MaxFaults
    /\ m \in net
    /\ ServerApply(m)
    /\ resp' = Answer(m, "ok")
    /\ faults' = faults + 1
    /\ UNCHANGED <<queueVars, clientVars, net, flusher, reqNext, rejects>>

DropRequest(m) ==
    /\ faults < MaxFaults
    /\ m \in net
    /\ net' = net \ {m}
    /\ resp' = Answer(m, "fail")
    /\ faults' = faults + 1
    /\ UNCHANGED <<queueVars, clientVars, serverVars, flusher, reqNext, rejects>>

Reject(m) ==
    /\ rejects < MaxRejects
    /\ m \in net
    /\ Current(m)
    /\ resp = "none"
    /\ net' = net \ {m}
    /\ resp' = "rejected"
    /\ rejects' = rejects + 1
    /\ UNCHANGED <<queueVars, clientVars, serverVars, flusher, reqNext, faults>>

DropResponse ==
    /\ faults < MaxFaults
    /\ flusher.state = "waiting"
    /\ resp = "ok"
    /\ resp' = "fail"
    /\ faults' = faults + 1
    /\ UNCHANGED <<queueVars, clientVars, serverVars, net, flusher, reqNext, rejects>>

Timeout ==
    /\ StaleDelivery
    /\ faults < MaxFaults
    /\ flusher.state = "waiting"
    /\ resp = "none"
    /\ resp' = "fail"
    /\ faults' = faults + 1
    /\ UNCHANGED <<queueVars, clientVars, serverVars, net, flusher, reqNext, rejects>>

Retired(r, snap) == r.ent \in {s.ent : s \in snap} /\ r.seq <= Newest(Group(snap, r.ent)).seq

Confirm ==
    /\ flusher.state = "waiting"
    /\ resp = "ok"
    /\ rows' = {r \in rows : ~Retired(r, flusher.snap)}
    /\ flusher' = Idle
    /\ resp' = "none"
    /\ UNCHANGED <<reviving, clientVars, serverVars, net, reqNext, faults, rejects>>

RecordFailure ==
    /\ flusher.state = "waiting"
    /\ resp = "fail"
    /\ flusher' = Idle
    /\ resp' = "none"
    /\ UNCHANGED <<queueVars, clientVars, serverVars, net, reqNext, faults, rejects>>

DeadLetter ==
    /\ flusher.state = "waiting"
    /\ resp = "rejected"
    /\ rows' = {IF InSnap(r, flusher.snap) THEN [r EXCEPT !.dead = TRUE] ELSE r : r \in rows}
    /\ flusher' = Idle
    /\ resp' = "none"
    /\ UNCHANGED <<reviving, clientVars, serverVars, net, reqNext, faults, rejects>>

Revive ==
    /\ \E r \in rows : r.dead
    /\ rows' = {[r EXCEPT !.dead = FALSE] : r \in rows}
    /\ reviving' = reviving \cup {e \in Entities : HasDead(e)}
    /\ UNCHANGED <<clientVars, serverVars, wireVars>>

ShowRevived ==
    /\ reviving # {}
    /\ local' = [e \in Entities |->
            IF e \in reviving /\ Pending(e) THEN RowValue(Newest(Group(PendingRows, e))) ELSE local[e]]
    /\ reviving' = {}
    /\ UNCHANGED <<rows, intent, seqNext, serverVars, wireVars>>

Revalidate ==
    /\ local' = [e \in Entities |-> IF Pending(e) THEN local[e] ELSE server[e]]
    /\ UNCHANGED <<queueVars, intent, seqNext, serverVars, wireVars>>

Next ==
    \/ \E e \in Entities, k \in Kinds : Enqueue(e, k)
    \/ FlushRead
    \/ \E m \in net : Deliver(m) \/ DeliverDup(m) \/ DropRequest(m) \/ Reject(m)
    \/ DropResponse
    \/ Timeout
    \/ Confirm
    \/ RecordFailure
    \/ DeadLetter
    \/ Revive
    \/ ShowRevived
    \/ Revalidate

Fairness ==
    /\ WF_vars(FlushRead)
    /\ WF_vars(\E m \in net : Deliver(m))
    /\ WF_vars(Confirm)
    /\ WF_vars(RecordFailure)
    /\ WF_vars(DeadLetter)
    /\ WF_vars(ShowRevived)

Spec == Init /\ [][Next]_vars /\ Fairness

IntentValue(e) == IF intent[e].kind = "remove" THEN Absent ELSE intent[e].seq

NewestIntentKept ==
    \A e \in Entities :
        (intent[e].seq # 0 /\ intent[e].seq \notin seen) => \E r \in rows : r.ent = e /\ r.seq = intent[e].seq

RemoveNotResurrected ==
    \A e \in Entities \ reviving :
        (intent[e].kind = "remove" /\ \E r \in rows : r.ent = e /\ r.seq = intent[e].seq /\ ~r.dead) => local[e] = Absent

LocalKeepsIntent ==
    \A e \in Entities \ reviving :
        (intent[e].seq # 0 /\ ~HasDead(e)) =>
            \/ local[e] = IntentValue(e)
            \/ ~Pending(e) /\ server[e] = IntentValue(e)

ConfirmRetiresOnlyOlder ==
    [][Confirm => \A r \in rows \ rows' : \E u \in Units(flusher.snap) : u.ent = r.ent /\ r.seq <= u.op]_vars

DeadRowsDoNotShield ==
    [][Revalidate => \A e \in Entities : ~Pending(e) => local'[e] = server[e]]_vars

Drained == <>[](\A r \in rows : r.dead)
====
