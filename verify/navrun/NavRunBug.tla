---- MODULE NavRunBug ----
EXTENDS Integers, FiniteSets, TLC

\* Broken sibling of NavRun: every async terminal write is applied, including
\* a write from an older run that finished after a newer one.

RunIds == {1, 2, 3}

VARIABLES current, inflight, committed, highwater, analyzing, displayRun
vars == <<current, inflight, committed, highwater, analyzing, displayRun>>

Init ==
  /\ current = 0
  /\ inflight = {}
  /\ committed = 0
  /\ highwater = 0
  /\ analyzing = FALSE
  /\ displayRun = 0

Start ==
  /\ current < 3
  /\ current' = current + 1
  /\ inflight' = inflight \union {current + 1}
  /\ analyzing' = TRUE
  /\ UNCHANGED <<committed, highwater, displayRun>>

Finish(r) ==
  /\ r \in inflight
  /\ inflight' = inflight \ {r}
  /\ UNCHANGED current
  /\ committed' = r
  /\ highwater' = IF r > highwater THEN r ELSE highwater
  /\ displayRun' = r
  /\ analyzing' = FALSE

Done == UNCHANGED vars

Next == Start \/ (\E r \in RunIds: Finish(r)) \/ Done

Spec == Init /\ [][Next]_vars

CommittedNeverRegresses ==
  committed = highwater
====
