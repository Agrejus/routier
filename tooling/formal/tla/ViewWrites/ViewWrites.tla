---- MODULE ViewWrites ----
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Views, Mirrors, MaxSaves, Design

ASSUME Mirrors \subseteq Views
ASSUME MaxSaves \in Nat \ {0}
ASSUME Design \in {"beforeFix", "skipDisposed"}

VARIABLES source, notified, delivered, queue, phase, current, stored, chain, disposed, wentBack, wroteAfterDispose

vars == <<source, notified, delivered, queue, phase, current, stored, chain, disposed, wentBack, wroteAfterDispose>>

Max(set) == CHOOSE m \in set : \A n \in set : n <= m

Phases == {"idle", "reading", "waiting", "writing"}

TypeOK ==
    /\ source \in 1..MaxSaves
    /\ notified \in [Views -> 0..MaxSaves]
    /\ delivered \in [Views -> SUBSET (1..MaxSaves)]
    /\ phase \in [Views -> Phases]
    /\ current \in [Views -> 0..MaxSaves]
    /\ stored \in [Views -> SUBSET (1..MaxSaves)]
    /\ disposed \in [Views -> BOOLEAN]

Init ==
    /\ source = 1
    /\ notified = [v \in Views |-> 0]
    /\ delivered = [v \in Views |-> {}]
    /\ queue = [v \in Views |-> <<>>]
    /\ phase = [v \in Views |-> "idle"]
    /\ current = [v \in Views |-> 0]
    /\ stored = [v \in Views |-> {}]
    /\ chain = <<>>
    /\ disposed = [v \in Views |-> FALSE]
    /\ wentBack = FALSE
    /\ wroteAfterDispose = FALSE

Take(v, waiting) ==
    IF waiting = <<>> \/ disposed[v]
    THEN /\ phase' = [phase EXCEPT ![v] = "idle"]
         /\ queue' = [queue EXCEPT ![v] = waiting]
         /\ UNCHANGED current
    ELSE /\ phase' = [phase EXCEPT ![v] = "reading"]
         /\ current' = [current EXCEPT ![v] = Head(waiting)]
         /\ queue' = [queue EXCEPT ![v] = Tail(waiting)]

Save ==
    /\ source < MaxSaves
    /\ source' = source + 1
    /\ UNCHANGED <<notified, delivered, queue, phase, current, stored, chain, disposed, wentBack, wroteAfterDispose>>

Derive(v) ==
    /\ ~disposed[v]
    /\ notified[v] < source
    /\ notified' = [notified EXCEPT ![v] = source]
    /\ delivered' = [delivered EXCEPT ![v] = @ \cup {source}]
    /\ LET waiting == IF v \in Mirrors THEN <<source>> ELSE Append(queue[v], source)
       IN IF phase[v] = "idle"
          THEN Take(v, waiting)
          ELSE /\ queue' = [queue EXCEPT ![v] = waiting]
               /\ UNCHANGED <<phase, current>>
    /\ UNCHANGED <<source, stored, chain, disposed, wentBack, wroteAfterDispose>>

Settled(v) ==
    IF v \in Mirrors THEN stored[v] = {current[v]} ELSE current[v] \in stored[v]

ReadAnswered(v) ==
    /\ phase[v] = "reading"
    /\ IF disposed[v] \/ Settled(v)
       THEN /\ Take(v, queue[v])
            /\ UNCHANGED chain
       ELSE /\ chain' = Append(chain, v)
            /\ phase' = [phase EXCEPT ![v] = IF chain = <<>> THEN "writing" ELSE "waiting"]
            /\ UNCHANGED <<queue, current>>
    /\ UNCHANGED <<source, notified, delivered, stored, disposed, wentBack, wroteAfterDispose>>

StartWrite ==
    /\ chain # <<>>
    /\ LET v == Head(chain)
       IN /\ phase[v] = "waiting"
          /\ IF Design = "skipDisposed" /\ disposed[v]
             THEN /\ chain' = Tail(chain)
                  /\ Take(v, queue[v])
                  /\ UNCHANGED wroteAfterDispose
             ELSE /\ phase' = [phase EXCEPT ![v] = "writing"]
                  /\ wroteAfterDispose' = (wroteAfterDispose \/ disposed[v])
                  /\ UNCHANGED <<chain, queue, current>>
    /\ UNCHANGED <<source, notified, delivered, stored, disposed, wentBack>>

WriteLands ==
    /\ chain # <<>>
    /\ LET v == Head(chain)
       IN /\ phase[v] = "writing"
          /\ chain' = Tail(chain)
          /\ stored' = [stored EXCEPT ![v] = IF v \in Mirrors THEN {current[v]} ELSE @ \cup {current[v]}]
          /\ wentBack' = (wentBack \/ (v \in Mirrors /\ stored[v] # {} /\ current[v] < Max(stored[v])))
          /\ Take(v, queue[v])
    /\ UNCHANGED <<source, notified, delivered, disposed, wroteAfterDispose>>

Dispose(v) ==
    /\ ~disposed[v]
    /\ disposed' = [disposed EXCEPT ![v] = TRUE]
    /\ queue' = [queue EXCEPT ![v] = <<>>]
    /\ UNCHANGED <<source, notified, delivered, phase, current, stored, chain, wentBack, wroteAfterDispose>>

Next ==
    \/ Save
    \/ StartWrite
    \/ WriteLands
    \/ \E v \in Views : Derive(v) \/ ReadAnswered(v) \/ Dispose(v)

Fairness ==
    /\ WF_vars(StartWrite)
    /\ WF_vars(WriteLands)
    /\ \A v \in Views : WF_vars(Derive(v)) /\ WF_vars(ReadAnswered(v))

Spec == Init /\ [][Next]_vars /\ Fairness

OneViewWriteAtATime == Cardinality({v \in Views : phase[v] = "writing"}) <= 1

NeverBackwards == ~wentBack

NoWriteAfterDispose == ~wroteAfterDispose

HistoryKeepsOnlyDelivered == \A v \in Views \ Mirrors : stored[v] \subseteq delivered[v]

Reflects(v) ==
    IF v \in Mirrors THEN stored[v] = {source} ELSE stored[v] = delivered[v] /\ source \in stored[v]

EveryViewReflectsTheLastSave == <>[](\A v \in Views : disposed[v] \/ Reflects(v))

====
