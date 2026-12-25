---- MODULE OptimisticConcurrency ----
EXTENDS Naturals

CONSTANTS Stores, MaxWrites, UncheckedWrites, Reincarnation, FreshTokens

ASSUME MaxWrites \in Nat
ASSUME UncheckedWrites \in BOOLEAN
ASSUME Reincarnation \in BOOLEAN
ASSUME FreshTokens \in BOOLEAN

None == 0

Idle == [phase |-> "idle", kind |-> "none", expected |-> None, version |-> None, content |-> None, basis |-> None]

VARIABLES exists, content, version, nextContent, observed, basis, reading, snapshot, writing, lost, shrank

vars == <<exists, content, version, nextContent, observed, basis, reading, snapshot, writing, lost, shrank>>

TypeOK ==
    /\ exists \in BOOLEAN
    /\ content \in Nat
    /\ version \in Nat
    /\ observed \in [Stores -> Nat]
    /\ basis \in [Stores -> Nat]
    /\ reading \in [Stores -> BOOLEAN]
    /\ writing \in [Stores -> [phase : {"idle", "sent", "applied", "rejected"},
                               kind : {"none", "update", "remove", "add"},
                               expected : Nat, version : Nat, content : Nat, basis : Nat]]
    /\ lost \in BOOLEAN
    /\ shrank \in BOOLEAN

Init ==
    /\ exists = TRUE
    /\ content = 1
    /\ version = 1
    /\ nextContent = 2
    /\ observed = [s \in Stores |-> None]
    /\ basis = [s \in Stores |-> None]
    /\ reading = [s \in Stores |-> FALSE]
    /\ snapshot = [s \in Stores |-> [exists |-> FALSE, content |-> None, version |-> None]]
    /\ writing = [s \in Stores |-> Idle]
    /\ lost = FALSE
    /\ shrank = FALSE

ReadStart(s) ==
    /\ ~reading[s]
    /\ reading' = [reading EXCEPT ![s] = TRUE]
    /\ snapshot' = [snapshot EXCEPT ![s] = [exists |-> exists, content |-> content, version |-> version]]
    /\ UNCHANGED <<exists, content, version, nextContent, observed, basis, writing, lost, shrank>>

ReadAnswered(s) ==
    /\ reading[s]
    /\ reading' = [reading EXCEPT ![s] = FALSE]
    /\ IF snapshot[s].exists
       THEN /\ observed' = [observed EXCEPT ![s] = snapshot[s].version]
            /\ basis' = [basis EXCEPT ![s] = snapshot[s].content]
       ELSE /\ basis' = [basis EXCEPT ![s] = None]
            /\ UNCHANGED observed
    /\ UNCHANGED <<exists, content, version, nextContent, snapshot, writing, lost, shrank>>

Send(s, kind, expected, newVersion) ==
    /\ writing[s].phase = "idle"
    /\ nextContent <= MaxWrites
    /\ nextContent' = nextContent + 1
    /\ writing' = [writing EXCEPT ![s] = [phase |-> "sent", kind |-> kind, expected |-> expected,
                                          version |-> newVersion, content |-> nextContent, basis |-> basis[s]]]
    /\ UNCHANGED <<exists, content, version, observed, basis, reading, snapshot, lost, shrank>>

FreshToken == nextContent

UpdateToken(s) ==
    IF FreshTokens THEN FreshToken
    ELSE IF observed[s] # None THEN observed[s] + 1 ELSE 1

AddToken == IF FreshTokens THEN FreshToken ELSE 1

UpdateStart(s) ==
    /\ basis[s] # None
    /\ observed[s] # None \/ UncheckedWrites
    /\ Send(s, "update", observed[s], UpdateToken(s))

RemoveStart(s) ==
    /\ Reincarnation
    /\ basis[s] # None
    /\ Send(s, "remove", None, None)

AddStart(s) ==
    /\ Reincarnation
    /\ basis[s] = None
    /\ Send(s, "add", None, AddToken)

Outcome(s, phase) == writing' = [writing EXCEPT ![s].phase = phase]

InnerUpdate(s) ==
    LET w == writing[s]
    IN IF w.expected # None /\ (~exists \/ version # w.expected)
       THEN /\ Outcome(s, "rejected")
            /\ UNCHANGED <<exists, content, version, lost, shrank>>
       ELSE /\ Outcome(s, "applied")
            /\ lost' = (lost \/ (w.expected # None /\ content # w.basis))
            /\ IF exists
               THEN /\ content' = w.content
                    /\ version' = w.version
                    /\ shrank' = (shrank \/ w.version < version)
               ELSE UNCHANGED <<content, version, shrank>>
            /\ UNCHANGED exists

InnerRemove(s) ==
    /\ Outcome(s, "applied")
    /\ exists' = FALSE
    /\ UNCHANGED <<content, version, lost, shrank>>

InnerAdd(s) ==
    IF exists
    THEN /\ Outcome(s, "rejected")
         /\ UNCHANGED <<exists, content, version, lost, shrank>>
    ELSE /\ Outcome(s, "applied")
         /\ exists' = TRUE
         /\ content' = writing[s].content
         /\ version' = writing[s].version
         /\ UNCHANGED <<lost, shrank>>

InnerWrite(s) ==
    /\ writing[s].phase = "sent"
    /\ CASE writing[s].kind = "update" -> InnerUpdate(s)
         [] writing[s].kind = "remove" -> InnerRemove(s)
         [] OTHER -> InnerAdd(s)
    /\ UNCHANGED <<nextContent, observed, basis, reading, snapshot>>

Remember(s, seenVersion, seenContent) ==
    /\ observed' = [observed EXCEPT ![s] = seenVersion]
    /\ basis' = [basis EXCEPT ![s] = seenContent]

WriteAnswered(s) ==
    LET w == writing[s]
    IN /\ w.phase \in {"applied", "rejected"}
       /\ writing' = [writing EXCEPT ![s] = Idle]
       /\ CASE w.phase = "rejected" /\ w.kind = "update" ->
                    /\ observed' = [observed EXCEPT ![s] = None]
                    /\ UNCHANGED basis
            [] w.phase = "rejected" -> UNCHANGED <<observed, basis>>
            [] w.kind = "remove" -> Remember(s, None, None)
            [] OTHER -> Remember(s, w.version, w.content)
       /\ UNCHANGED <<exists, content, version, nextContent, reading, snapshot, lost, shrank>>

Next ==
    \E s \in Stores :
        \/ ReadStart(s) \/ ReadAnswered(s)
        \/ UpdateStart(s) \/ RemoveStart(s) \/ AddStart(s)
        \/ InnerWrite(s) \/ WriteAnswered(s)

Spec == Init /\ [][Next]_vars

NoLostCheckedUpdate == ~lost

VersionOnlyGrows == ~shrank

====
