DROP TRIGGER IF EXISTS timeline_history_event_delete;
--> statement-breakpoint
CREATE TRIGGER timeline_history_event_delete AFTER DELETE ON events
WHEN NOT (
  OLD.type IN (
    'item/commandExecution/outputDelta',
    'item/agentMessage/delta',
    'item/reasoning/textDelta',
    'item/reasoning/summaryTextDelta'
  )
  AND OLD.item_id IS NOT NULL
  AND OLD.turn_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM events AS completed INDEXED BY events_thread_turn_type_item_sequence_idx
    WHERE completed.thread_id = OLD.thread_id
      AND completed.turn_id = OLD.turn_id
      AND completed.type = 'item/completed'
      AND completed.item_id = OLD.item_id
      AND completed.parent_tool_call_id IS OLD.parent_tool_call_id
      AND completed.sequence > OLD.sequence
      AND (
        OLD.type != 'item/commandExecution/outputDelta'
        OR (
          json_valid(completed.data)
          AND json_type(completed.data, '$.item.aggregatedOutput') IS NOT NULL
        )
      )
  )
  AND EXISTS (
    SELECT 1
    FROM events AS earliest INDEXED BY events_thread_turn_type_item_sequence_idx
    WHERE earliest.thread_id = OLD.thread_id
      AND earliest.turn_id = OLD.turn_id
      AND earliest.type = OLD.type
      AND earliest.item_id = OLD.item_id
      AND earliest.parent_tool_call_id IS OLD.parent_tool_call_id
      AND earliest.sequence < OLD.sequence
  )
)
BEGIN
  UPDATE thread_history_epochs SET
    epoch = lower(hex(randomblob(16))),
    rewrite_epoch = lower(hex(randomblob(16)))
  WHERE thread_id = OLD.thread_id;
END;
