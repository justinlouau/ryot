# Garbage collection

The module owns the workflow garbage collector. Domain repositories retain ownership of their tables and deletion rules.

The workflow engine records execution membership and terminal results in `workflow_execution` and durable progress in `workflow_step`. Child admission, step writes and expiry lock the root execution row. Active executions, unfinished descendants, and unfired durable clocks prevent collection of the entire tree; completing an execution deletes the clocks it left unfired, such as one that lost a race.

An execution that succeeds deletes its steps in the transaction that completes it, since only an unfinished execution replays them. A step written afterwards is dropped. A failed execution keeps its steps until its tree is collected, so the failure can be examined.

The frequent cron collects trees 24 hours after their last execution completes. Batches expire at most 100 trees and clear at most 1,000 executions by deleting their steps and stored payloads and results, and repeat until nothing is left or their share of the tick is used. Expiry fences the whole tree before deletion; interrupted cleanup resumes from the persisted pending records.

Cleared executions retain compact records. Expired execution IDs cannot be submitted again, new descendants cannot join an expired tree, and late step writes cannot recreate its storage. An intentional rerun uses a new execution ID. A tree's records are deleted together 30 days after they were cleared. An owner that still asks whether its execution ran keeps the tree: the root of an import run that has not ended, and of a cron slot whose run was claimed but not yet marked admitted. Every other owner keeps its own record, as plugin crons do with the last slot they considered.
