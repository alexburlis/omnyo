# Chat minimap data

All four directions use the same local sample data. The 100-prompt station search conversation recreates the earlier headless Chrome comparison sample in this chat. Nineteen turns have individual copy and 81 use the numbered station review pattern. The four-prompt sample comes from CONVERSATION_STEPS in apps/app/src/components/thread/timeline/StreamingRows.stories.tsx. Its seven assistant rows are grouped under the four preceding user messages. The mock renders the ordinal separately from the question. Counts below describe the fixtures only. Production coverage is unknown.

| Element                           | Field or derivation                             | Class   | Long sample | Short sample |
| --------------------------------- | ----------------------------------------------- | ------- | ----------- | ------------ |
| Sent bubble                       | user row text                                   | ✅ Real | 100/100     | 4/4          |
| Response                          | assistant row text                              | ✅ Real | 100/100     | 7/7          |
| Hover excerpt and list title      | user row text                                   | ✅ Real | 100/100     | 4/4          |
| Jump target and number            | ordered user row index                          | ✅ Real | 100/100     | 4/4          |
| Counter, scrubber and page bounds | count of user rows                              | ✅ Real | 100/100     | 4/4          |
| Reading position                  | first visible turn in sample scroll container   | ✅ Real | 100/100     | 4/4          |
| Miniature prompt and reply bars   | lengths of user text and grouped assistant text | ✅ Real | 100/100     | 4/4          |

No aspirational fields. The miniature is a text-length estimate, not measured page geometry. Each sample is loaded in full. Live history paging, attachment-only prompts and streaming updates are outside this comparison.
