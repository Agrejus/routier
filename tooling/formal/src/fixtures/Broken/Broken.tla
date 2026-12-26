---- MODULE Broken ----
EXTENDS Naturals
VARIABLE count
Init == count = 0
Next == count < 2 /\ count' = count + 1
Spec == Init /\ [][Next]_count
StaysZero == count = 0
====
