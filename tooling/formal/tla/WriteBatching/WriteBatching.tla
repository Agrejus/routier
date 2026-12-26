---- MODULE WriteBatching ----
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Writes, Schemas, MaxBatch, Misuse

ASSUME MaxBatch \in Nat \ {0}
ASSUME Misuse \in BOOLEAN

VARIABLES
    schemasOf, bad, isAtomic, innerAtomic,
    submitted, arrival, queue, phase, current, groups, singles,
    applied, appliedOrder, answers, outcome,
    destroyed, destroyPending, innerDestroyed

fixed == <<schemasOf, bad, isAtomic, innerAtomic>>
vars == <<schemasOf, bad, isAtomic, innerAtomic, submitted, arrival, queue, phase, current, groups, singles,
          applied, appliedOrder, answers, outcome, destroyed, destroyPending, innerDestroyed>>

NonEmptySchemaSets == (SUBSET Schemas) \ {{}}

Range(seq) =={seq[i] : i \in DOMAIN seq}

Min(a, b) == IF a <= b THEN a ELSE b

Promised(wrapper, inner) == IF Misuse THEN wrapper /\ ~inner ELSE wrapper => inner

Claimed(group) == UNION {schemasOf[w] : w \in Range(group)}

RECURSIVE PrepareFrom(_, _)
PrepareFrom(prepared, items) ==
    IF items = <<>> THEN prepared
    ELSE LET w == Head(items)
             last == prepared[Len(prepared)]
         IN IF prepared # <<>> /\ isAtomic /\ schemasOf[w] \cap Claimed(last) = {}
            THEN PrepareFrom([prepared EXCEPT ![Len(prepared)] = Append(last, w)], Tail(items))
            ELSE PrepareFrom(Append(prepared, <<w>>), Tail(items))

Prepare(batch) == PrepareFrom(<<>>, batch)

Answer(ws, result) ==
    /\ answers' = [w \in Writes |-> IF w \in ws THEN answers[w] + 1 ELSE answers[w]]
    /\ outcome' = [w \in Writes |-> IF w \in ws THEN result ELSE outcome[w]]

Apply(seq) ==
    /\ applied' = [w \in Writes |-> IF w \in Range(seq) THEN applied[w] + 1 ELSE applied[w]]
    /\ appliedOrder' = appliedOrder \o seq

Good(seq) == SelectSeq(seq, LAMBDA w : w \notin bad)

Drain(waiting) ==
    LET size == Min(MaxBatch, Len(waiting))
        prepared == Prepare(SubSeq(waiting, 1, size))
    IN /\ queue' = SubSeq(waiting, size + 1, Len(waiting))
       /\ singles' = <<>>
       /\ IF size = 0
          THEN /\ phase' = "idle"
               /\ current' = <<>>
               /\ groups' = <<>>
               /\ innerDestroyed' = (innerDestroyed \/ destroyPending)
               /\ destroyPending' = FALSE
          ELSE /\ phase' = "group"
               /\ current' = Head(prepared)
               /\ groups' = Tail(prepared)
               /\ UNCHANGED <<innerDestroyed, destroyPending>>

Advance(waiting) ==
    IF groups # <<>>
    THEN /\ phase' = "group"
         /\ current' = Head(groups)
         /\ groups' = Tail(groups)
         /\ singles' = <<>>
         /\ queue' = waiting
         /\ UNCHANGED <<innerDestroyed, destroyPending>>
    ELSE Drain(waiting)

TypeOK ==
    /\ schemasOf \in [Writes -> NonEmptySchemaSets]
    /\ bad \subseteq Writes
    /\ isAtomic \in BOOLEAN
    /\ innerAtomic \in BOOLEAN
    /\ submitted \subseteq Writes
    /\ phase \in {"idle", "group", "single"}
    /\ applied \in [Writes -> Nat]
    /\ answers \in [Writes -> Nat]
    /\ outcome \in [Writes -> {"none", "ok", "failed", "destroyed"}]

Init ==
    /\ schemasOf \in [Writes -> NonEmptySchemaSets]
    /\ bad \in SUBSET Writes
    /\ isAtomic \in BOOLEAN
    /\ innerAtomic \in BOOLEAN
    /\ Promised(isAtomic, innerAtomic)
    /\ submitted = {}
    /\ arrival = <<>>
    /\ queue = <<>>
    /\ phase = "idle"
    /\ current = <<>>
    /\ groups = <<>>
    /\ singles = <<>>
    /\ applied = [w \in Writes |-> 0]
    /\ appliedOrder = <<>>
    /\ answers = [w \in Writes |-> 0]
    /\ outcome = [w \in Writes |-> "none"]
    /\ destroyed = FALSE
    /\ destroyPending = FALSE
    /\ innerDestroyed = FALSE

Submit(w) ==
    /\ w \notin submitted
    /\ submitted' = submitted \cup {w}
    /\ arrival' = Append(arrival, w)
    /\ IF destroyed
       THEN /\ Answer({w}, "destroyed")
            /\ UNCHANGED <<queue, phase, current, groups, singles, applied, appliedOrder, destroyPending, innerDestroyed>>
       ELSE /\ UNCHANGED <<answers, outcome, applied, appliedOrder>>
            /\ IF phase = "idle"
               THEN Drain(Append(queue, w))
               ELSE /\ queue' = Append(queue, w)
                    /\ UNCHANGED <<phase, current, groups, singles, destroyPending, innerDestroyed>>
    /\ UNCHANGED <<fixed, destroyed>>

InnerAnswersGroup ==
    /\ phase = "group"
    /\ IF Range(current) \cap bad = {}
       THEN /\ Apply(current)
            /\ Answer(Range(current), "ok")
            /\ Advance(queue)
       ELSE /\ IF innerAtomic THEN UNCHANGED <<applied, appliedOrder>> ELSE Apply(Good(current))
            /\ IF Len(current) = 1
               THEN /\ Answer(Range(current), "failed")
                    /\ Advance(queue)
               ELSE /\ UNCHANGED <<answers, outcome, current, groups, queue, destroyPending, innerDestroyed>>
                    /\ phase' = "single"
                    /\ singles' = current
    /\ UNCHANGED <<fixed, submitted, arrival, destroyed>>

InnerAnswersOne ==
    /\ phase = "single"
    /\ LET w == Head(singles)
       IN IF w \in bad
          THEN /\ Answer({w}, "failed")
               /\ UNCHANGED <<applied, appliedOrder>>
          ELSE /\ Answer({w}, "ok")
               /\ Apply(<<w>>)
    /\ IF Len(singles) = 1
       THEN Advance(queue)
       ELSE /\ singles' = Tail(singles)
            /\ UNCHANGED <<phase, current, groups, queue, destroyPending, innerDestroyed>>
    /\ UNCHANGED <<fixed, submitted, arrival, destroyed>>

Destroy ==
    /\ ~destroyed
    /\ destroyed' = TRUE
    /\ queue' = <<>>
    /\ Answer(Range(queue), "destroyed")
    /\ IF phase = "idle"
       THEN /\ innerDestroyed' = TRUE
            /\ UNCHANGED destroyPending
       ELSE /\ destroyPending' = TRUE
            /\ UNCHANGED innerDestroyed
    /\ UNCHANGED <<fixed, submitted, arrival, phase, current, groups, singles, applied, appliedOrder>>

DrainStep == InnerAnswersGroup \/ InnerAnswersOne

Next == (\E w \in Writes : Submit(w)) \/ DrainStep \/ Destroy

Spec == Init /\ [][Next]_vars /\ WF_vars(DrainStep)

AppliedAtMostOnce == \A w \in Writes : applied[w] <= 1

AnsweredAtMostOnce == \A w \in Writes : answers[w] <= 1

OkMeansAppliedOnce == \A w \in Writes : outcome[w] = "ok" => applied[w] = 1

FailedMeansRejected == \A w \in Writes : outcome[w] = "failed" => w \in bad

RejectedNeverApplied == \A w \in bad : applied[w] = 0

BatchesOfOneWithoutPromise == ~isAtomic => Len(current) <= 1

Position(seq, w) == CHOOSE i \in DOMAIN seq : seq[i] = w

SchemaOrderKept ==
    \A v, w \in Range(appliedOrder) :
        (v # w /\ schemasOf[v] \cap schemasOf[w] # {} /\ Position(arrival, v) < Position(arrival, w))
            => Position(appliedOrder, v) < Position(appliedOrder, w)

NoWriteAfterInnerDestroy == innerDestroyed => phase = "idle"

EveryWriteAnswered == \A w \in Writes : (w \in submitted) ~> (answers[w] >= 1)

====
