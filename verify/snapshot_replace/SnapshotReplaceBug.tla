---- MODULE SnapshotReplaceBug ----
EXTENDS Integers, FiniteSets, TLC

\* Broken sibling of SnapshotReplace: an old import deletes every row for the
\* holding instead of only rows at or before its own statement date.

CONSTANTS Old, New
ASSUME Old < New

Rows == {<<Old, 100>>, <<New, 0>>}

VARIABLES snap, newWritten
vars == <<snap, newWritten>>

Init ==
  /\ snap = {}
  /\ newWritten = FALSE

WriteOld ==
  /\ snap' = {<<Old, 100>>}
  /\ UNCHANGED newWritten

WriteNew ==
  /\ snap' = {r \in snap: r[1] > New} \union {<<New, 0>>}
  /\ newWritten' = TRUE

Next == WriteOld \/ WriteNew

Spec == Init /\ [][Next]_vars

NewestZeroSurvives ==
  newWritten =>
    /\ <<New, 0>> \in snap
    /\ \A r \in snap: r[1] <= New
====
