---- MODULE SwrSync ----
EXTENDS Integers, FiniteSets

CONSTANTS Entities, MaxWrites, MaxRemote, MaxFaults, MaxConflicts, Echo, Resolutions

Absent == -1
Kinds == {"add", "update", "remove"}
NoRow == [rev |-> 0, kind |-> "none", val |-> Absent, dead |-> FALSE]
NoChange == [seq |-> 0, kind |-> "none", val |-> Absent]
Idle == [state |-> "idle", snap |-> [e \in Entities |-> 0], echo |-> {}, remote |-> [e \in Entities |-> Absent]]
NoMessage == [sent |-> FALSE, units |-> {}]
NotFetching == [state |-> "idle", rows |-> [e \in Entities |-> Absent]]

VARIABLES local, server, seen, queue, intent, settled, counter, writes, remotes, faults, conflicts, events, flusher, net, resp, reval

clientVars == <<local, queue, intent, writes>>
serverVars == <<server, seen, remotes>>
wireVars == <<flusher, net, resp, faults, conflicts>>
vars == <<clientVars, serverVars, wireVars, settled, counter, events, reval>>

Pending(e) == queue[e].rev # 0 /\ ~queue[e].dead
ValueOf(kind, v) == IF kind = "remove" THEN Absent ELSE v

Enqueued(old, c) ==
    [rev |-> c.seq,
     kind |-> IF c.kind = "remove" THEN "remove" ELSE IF old.kind = "add" /\ ~old.dead THEN "add" ELSE c.kind,
     val |-> c.val,
     dead |-> FALSE]

Init ==
    /\ \E start \in [Entities -> {Absent, 0}] : local = start /\ server = start
    /\ seen = {}
    /\ queue = [e \in Entities |-> NoRow]
    /\ intent = [e \in Entities |-> NoChange]
    /\ settled = [e \in Entities |-> 0]
    /\ counter = 1
    /\ writes = 0
    /\ remotes = 0
    /\ faults = 0
    /\ conflicts = 0
    /\ events = 0
    /\ flusher = Idle
    /\ net = NoMessage
    /\ resp = "none"
    /\ reval = NotFetching

KindAllowed(e, k) == IF k = "add" THEN local[e] = Absent ELSE local[e] # Absent

LocalWrite(e, k) ==
    /\ writes < MaxWrites
    /\ KindAllowed(e, k)
    /\ LET c == [seq |-> counter, kind |-> k, val |-> ValueOf(k, counter)] IN
        /\ local' = [local EXCEPT ![e] = c.val]
        /\ queue' = [queue EXCEPT ![e] = Enqueued(queue[e], c)]
        /\ intent' = [intent EXCEPT ![e] = c]
    /\ counter' = counter + 1
    /\ writes' = writes + 1
    /\ UNCHANGED <<serverVars, wireVars, settled, events, reval>>

RemoteWrite(e, v) ==
    /\ remotes < MaxRemote
    /\ server' = [server EXCEPT ![e] = v]
    /\ remotes' = remotes + 1
    /\ counter' = counter + 1
    /\ UNCHANGED <<clientVars, seen, wireVars, settled, events, reval>>

UnitOf(e) == [ent |-> e, kind |-> queue[e].kind, op |-> queue[e].rev, val |-> queue[e].val]

FlushRead ==
    /\ flusher.state = "idle"
    /\ \E e \in Entities : Pending(e)
    /\ flusher' = [Idle EXCEPT !.state = "waiting", !.snap = [e \in Entities |-> IF Pending(e) THEN queue[e].rev ELSE 0]]
    /\ net' = [sent |-> TRUE, units |-> {UnitOf(e) : e \in {x \in Entities : Pending(x)}}]
    /\ UNCHANGED <<clientVars, serverVars, resp, faults, conflicts, settled, counter, events, reval>>

Fresh == {u \in net.units : u.op \notin seen}

ServerApply ==
    /\ server' = [e \in Entities |->
            IF \E u \in Fresh : u.ent = e THEN (CHOOSE u \in Fresh : u.ent = e).val ELSE server[e]]
    /\ seen' = seen \cup {u.op : u \in Fresh}

Deliver ==
    /\ net.sent
    /\ ServerApply
    /\ net' = NoMessage
    /\ resp' = "ok"
    /\ flusher' = [flusher EXCEPT !.echo = {[ent |-> u.ent, val |-> u.val] : u \in {f \in Fresh : f.kind # "remove"}}]
    /\ UNCHANGED <<clientVars, remotes, faults, conflicts, settled, counter, events, reval>>

DeliverConflict ==
    /\ conflicts < MaxConflicts
    /\ net.sent
    /\ Cardinality(net.units) = 1
    /\ net' = NoMessage
    /\ resp' = "conflict"
    /\ conflicts' = conflicts + 1
    /\ flusher' = [flusher EXCEPT !.remote = server]
    /\ UNCHANGED <<clientVars, serverVars, faults, settled, counter, events, reval>>

DropRequest ==
    /\ faults < MaxFaults
    /\ net.sent
    /\ net' = NoMessage
    /\ resp' = "fail"
    /\ faults' = faults + 1
    /\ UNCHANGED <<clientVars, serverVars, flusher, conflicts, settled, counter, events, reval>>

DropResponse ==
    /\ faults < MaxFaults
    /\ net.sent
    /\ ServerApply
    /\ net' = NoMessage
    /\ resp' = "fail"
    /\ faults' = faults + 1
    /\ UNCHANGED <<clientVars, remotes, flusher, conflicts, settled, counter, events, reval>>

Retire(e) == IF flusher.snap[e] # 0 /\ queue[e].rev = flusher.snap[e] THEN NoRow ELSE queue[e]

Confirm ==
    /\ flusher.state = "waiting"
    /\ resp = "ok"
    /\ queue' = [e \in Entities |-> Retire(e)]
    /\ flusher' = IF Echo /\ flusher.echo # {} THEN [flusher EXCEPT !.state = "echo"] ELSE Idle
    /\ resp' = "none"
    /\ UNCHANGED <<local, intent, writes, serverVars, net, faults, conflicts, settled, counter, events, reval>>

Echoed(e) == {x \in flusher.echo : x.ent = e}

EchoApply ==
    /\ flusher.state = "echo"
    /\ local' = [e \in Entities |-> IF Echoed(e) # {} /\ ~Pending(e) THEN (CHOOSE x \in Echoed(e) : TRUE).val ELSE local[e]]
    /\ flusher' = Idle
    /\ UNCHANGED <<queue, intent, writes, serverVars, net, resp, faults, conflicts, settled, counter, events, reval>>

RecordFailure ==
    /\ flusher.state = "waiting"
    /\ resp = "fail"
    /\ flusher' = Idle
    /\ resp' = "none"
    /\ UNCHANGED <<clientVars, serverVars, net, faults, conflicts, settled, counter, events, reval>>

Refused == CHOOSE e \in Entities : flusher.snap[e] # 0
Superseded == queue[Refused].rev # flusher.snap[Refused]

SettleServer ==
    LET e == Refused IN
        /\ local' = [local EXCEPT ![e] = flusher.remote[e]]
        /\ queue' = [queue EXCEPT ![e] = Retire(e)]
        /\ settled' = [settled EXCEPT ![e] = flusher.snap[e]]
        /\ events' = events + 1
        /\ UNCHANGED counter

SettleMerged ==
    LET e == Refused
        merged == [seq |-> counter, kind |-> IF flusher.remote[e] = Absent THEN "add" ELSE "update", val |-> counter]
    IN
        /\ local' = [local EXCEPT ![e] = merged.val]
        /\ queue' = [queue EXCEPT ![e] = Enqueued(Retire(e), merged)]
        /\ settled' = [settled EXCEPT ![e] = flusher.snap[e]]
        /\ counter' = counter + 1
        /\ events' = events + 1

SettleReject ==
    LET e == Refused IN
        /\ queue' = [queue EXCEPT ![e].dead = TRUE]
        /\ events' = events + 1
        /\ UNCHANGED <<local, settled, counter>>

Settle(r) ==
    /\ flusher.state = "waiting"
    /\ resp = "conflict"
    /\ IF r = "deferred" \/ Superseded
       THEN /\ events' = IF r = "deferred" THEN events + 1 ELSE events
            /\ UNCHANGED <<local, queue, settled, counter>>
       ELSE \/ r = "server" /\ SettleServer
            \/ r = "merged" /\ SettleMerged
            \/ r = "reject" /\ SettleReject
    /\ flusher' = Idle
    /\ resp' = "none"
    /\ UNCHANGED <<intent, writes, serverVars, net, faults, conflicts, reval>>

Fetch ==
    /\ reval.state = "idle"
    /\ reval' = [state |-> "fetched", rows |-> server]
    /\ UNCHANGED <<clientVars, serverVars, wireVars, settled, counter, events>>

RevalidateApply ==
    /\ reval.state = "fetched"
    /\ local' = [e \in Entities |-> IF Pending(e) THEN local[e] ELSE reval.rows[e]]
    /\ reval' = NotFetching
    /\ UNCHANGED <<queue, intent, writes, serverVars, wireVars, settled, counter, events>>

Next ==
    \/ \E e \in Entities, k \in Kinds : LocalWrite(e, k)
    \/ \E e \in Entities, v \in {Absent, counter} : RemoteWrite(e, v)
    \/ FlushRead
    \/ Deliver
    \/ DeliverConflict
    \/ DropRequest
    \/ DropResponse
    \/ Confirm
    \/ EchoApply
    \/ RecordFailure
    \/ \E r \in Resolutions : Settle(r)
    \/ Fetch
    \/ RevalidateApply

Fairness ==
    /\ WF_vars(FlushRead)
    /\ WF_vars(Deliver)
    /\ WF_vars(Confirm)
    /\ WF_vars(EchoApply)
    /\ WF_vars(RecordFailure)
    /\ WF_vars(\E r \in Resolutions : Settle(r))
    /\ WF_vars(Fetch)
    /\ WF_vars(RevalidateApply)

Spec == Init /\ [][Next]_vars /\ Fairness

UserPending(e) == intent[e] # NoChange /\ queue[e].rev = intent[e].seq /\ ~queue[e].dead

LocalShowsPendingWrite == \A e \in Entities : UserPending(e) => local[e] = intent[e].val

NewerWriteSurvives ==
    \A e \in Entities :
        (intent[e] # NoChange /\ intent[e].seq > settled[e] /\ intent[e].seq \notin seen) => queue[e].rev = intent[e].seq

ConflictNeverSilent ==
    [][\A e \in Entities :
        (resp = "conflict" /\ resp' = "none" /\ flusher.snap[e] # 0 /\ queue[e].rev = flusher.snap[e] /\ queue'[e] # queue[e])
            => events' = events + 1]_vars

Converges == <>[](\A e \in Entities : local[e] = server[e])
====
