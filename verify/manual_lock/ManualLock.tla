---- MODULE ManualLock ----
EXTENDS Integers, FiniteSets, TLC

\* Models the duplicate check and insert in add_manual_transaction when the
\* caller holds app.ingest.cas._IMPORT_LOCK. Both threads submit the same
\* transaction, so at most one may write it.

CONSTANTS T1, T2
Threads == {T1, T2}
NoHolder == "none"

VARIABLES pc, holder, saw, written
vars == <<pc, holder, saw, written>>

States == {"idle", "critical", "checked", "done"}

Init ==
  /\ pc = [t \in Threads |-> "idle"]
  /\ holder = NoHolder
  /\ saw = [t \in Threads |-> FALSE]
  /\ written = 0

Acquire(t) ==
  /\ pc[t] = "idle"
  /\ holder = NoHolder
  /\ holder' = t
  /\ pc' = [pc EXCEPT ![t] = "critical"]
  /\ UNCHANGED <<saw, written>>

CheckDuplicate(t) ==
  /\ pc[t] = "critical"
  /\ holder = t
  /\ saw' = [saw EXCEPT ![t] = (written > 0)]
  /\ pc' = [pc EXCEPT ![t] = "checked"]
  /\ UNCHANGED <<holder, written>>

WriteAndRelease(t) ==
  /\ pc[t] = "checked"
  /\ holder = t
  /\ written' = IF saw[t] THEN written ELSE written + 1
  /\ holder' = NoHolder
  /\ pc' = [pc EXCEPT ![t] = "done"]
  /\ UNCHANGED saw

Done ==
  /\ \A t \in Threads: pc[t] = "done"
  /\ UNCHANGED vars

Next ==
  \/ \E t \in Threads: Acquire(t)
  \/ \E t \in Threads: CheckDuplicate(t)
  \/ \E t \in Threads: WriteAndRelease(t)
  \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pc \in [Threads -> States]
  /\ holder \in Threads \union {NoHolder}
  /\ saw \in [Threads -> BOOLEAN]
  /\ written \in 0..2

AtMostOneWrite == written <= 1
====
