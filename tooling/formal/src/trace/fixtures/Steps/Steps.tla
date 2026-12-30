---- MODULE Steps ----
EXTENDS Integers
VARIABLE count
Init == count = 0
Up == count' = count + 1
Down == count > 0 /\ count' = count - 1
====
