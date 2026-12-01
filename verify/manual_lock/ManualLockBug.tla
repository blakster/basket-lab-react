---- MODULE ManualLockBug ----
EXTENDS Integers, FiniteSets, TLC

\* Broken sibling of ManualLock: the lock is missing, so both threads can
\* check before either writes and then both insert the same transaction.

CONSTANTS T1, T2
Threads == {T1, T2}

VARIABLES pc, saw, written
vars == <<pc, saw, written>>

States == {"idle", "checked", "done"}

Init ==
  /\ pc = [t \in Threads |-> "idle"]
  /\ saw = [t \in Threads |-> FALSE]
  /\ written = 0

CheckDuplicate(t) ==
  /\ pc[t] = "idle"
  /\ saw' = [saw EXCEPT ![t] = (written > 0)]
  /\ pc' = [pc EXCEPT ![t] = "checked"]
  /\ UNCHANGED written

Write(t) ==
  /\ pc[t] = "checked"
  /\ written' = IF saw[t] THEN written ELSE written + 1
  /\ pc' = [pc EXCEPT ![t] = "done"]
  /\ UNCHANGED saw

Done ==
  /\ \A t \in Threads: pc[t] = "done"
  /\ UNCHANGED vars

Next ==
  \/ \E t \in Threads: CheckDuplicate(t)
  \/ \E t \in Threads: Write(t)
  \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pc \in [Threads -> States]
  /\ saw \in [Threads -> BOOLEAN]
  /\ written \in 0..2

AtMostOneWrite == written <= 1
====
