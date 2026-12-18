import { useRef, useState, type KeyboardEvent } from "react";
import { AttachmentChip } from "@omnyo/shared-ui/attachment-chip";
import { Button } from "@omnyo/shared-ui/button";
import { Card } from "@omnyo/shared-ui/card";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";
import { Textarea } from "@omnyo/shared-ui/textarea";

const isSend = (event: KeyboardEvent) =>
  event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing;

export function ChatToolbarExample(props: {
  defaultText?: string;
  defaultRunning?: boolean;
  offline?: boolean;
}) {
  const [text, setText] = useState(props.defaultText ?? "");
  const [files, setFiles] = useState<string[]>([]);
  const [model, setModel] = useState("gpt-medium");
  const [running, setRunning] = useState(props.defaultRunning ?? false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const canSend = text.trim() !== "" || files.length > 0;

  const send = () => {
    if (!canSend || running) return;
    setText("");
    setFiles([]);
    setRunning(true);
  };

  const stop = () => {
    setRunning(false);
    textRef.current?.focus();
  };

  const attach = (input: HTMLInputElement) => {
    setFiles([...files, ...Array.from(input.files ?? [], (f) => f.name)]);
    input.value = "";
  };

  return (
    <Card className="flex w-full max-w-xl flex-col">
      <div className="flex flex-wrap gap-1.5 px-3 pt-3 empty:hidden">
        {files.map((name, index) => (
          <AttachmentChip
            key={`${name}-${String(index)}`}
            name={name}
            onRemove={() => {
              setFiles(files.filter((_, at) => at !== index));
              textRef.current?.focus();
            }}
          />
        ))}
      </div>
      <fieldset disabled={props.offline} className="contents">
        <Textarea
          ref={textRef}
          aria-label="Message"
          placeholder={props.offline ? "Mac Studio is offline" : "Ask anything"}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (!isSend(event)) return;
            event.preventDefault();
            send();
          }}
          className="max-h-48 resize-none border-0 px-3.5 pt-3 field-sizing-content"
        />
        <div className="flex items-center gap-1 px-2 pt-1 pb-2">
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            onChange={(event) => attach(event.currentTarget)}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label="Attach files"
            onClick={() => fileRef.current?.click()}
            className="text-muted-foreground"
          >
            <Icon name="Plus" aria-hidden="true" />
          </Button>
          <Select value={model} onValueChange={setModel}>
            <SelectTrigger aria-label="Model" className="w-auto min-w-0 gap-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="gpt-medium">GPT-5.5 Medium</SelectItem>
              <SelectItem value="gpt-high">GPT-5.5 High</SelectItem>
              <SelectItem value="opus">Claude Opus 4.8</SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant={running ? "secondary" : "default"}
            size="icon"
            aria-label={running ? "Stop run" : "Send"}
            disabled={!running && !canSend}
            onClick={running ? stop : send}
            className="ml-auto shrink-0 rounded-full"
          >
            <Icon name={running ? "Square" : "ArrowUp"} aria-hidden="true" />
          </Button>
        </div>
      </fieldset>
    </Card>
  );
}
