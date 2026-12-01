---- MODULE SnapshotReplace ----
EXTENDS Integers, FiniteSets, TLC

\* Models the date-bounded replacement in write_statement for one depository
\* holding. An older statement may be imported or retried after a newer
\* liquidation; its positive row may coexist in history but must not replace
\* the newer zero tombstone as the latest row.

CONSTANTS Old, New
ASSUME Old < New

Rows == {<<Old, 100>>, <<New, 0>>}

VARIABLES snap, newWritten
vars == <<snap, newWritten>>

Init ==
  /\ snap = {}
  /\ newWritten = FALSE

WriteOld ==
  /\ snap' = {r \in snap: r[1] > Old} \union {<<Old, 100>>}
  /\ UNCHANGED newWritten

WriteNew ==
  /\ snap' = {r \in snap: r[1] > New} \union {<<New, 0>>}
  /\ newWritten' = TRUE

Next == WriteOld \/ WriteNew

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ snap \subseteq Rows
  /\ newWritten \in BOOLEAN

NewestZeroSurvives ==
  newWritten =>
    /\ <<New, 0>> \in snap
    /\ \A r \in snap: r[1] <= New
====
