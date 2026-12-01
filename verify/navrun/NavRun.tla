---- MODULE NavRun ----
EXTENDS Integers, FiniteSets, TLC

\* Models apps/web/src/state/useNavQuery.ts run invalidation. Each Analyze
\* click starts a larger run id. An async terminal write is applied only while
\* its id is still the newest id; older writes are dropped.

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

TypeOK ==
  /\ current \in 0..3
  /\ inflight \subseteq RunIds
  /\ committed \in 0..3
  /\ highwater \in 0..3
  /\ analyzing \in BOOLEAN
  /\ displayRun \in 0..3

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
  /\ IF r = current
     THEN /\ committed' = r
          /\ highwater' = IF r > highwater THEN r ELSE highwater
          /\ displayRun' = r
          /\ analyzing' = FALSE
     ELSE UNCHANGED <<committed, highwater, displayRun, analyzing>>

Done == UNCHANGED vars

Next == Start \/ (\E r \in RunIds: Finish(r)) \/ Done

Spec == Init /\ [][Next]_vars

\* The run id whose payload is displayed can never move backwards after a
\* newer terminal write. highwater is the specification's write watermark.
CommittedNeverRegresses ==
  committed = highwater

DisplayedCommit ==
  displayRun = committed

AnalyzingMeansLatestInFlight ==
  analyzing => current \in inflight
====
