import { useState } from "react";
import { QuestionForm } from "@omnyo/shared-ui/question-form";
import type { Question } from "@omnyo/shared-ui/question-form-state";

const QUESTIONS: readonly Question[] = [
  {
    id: "branch",
    prompt: "Which branch should I open the pull request from?",
    shortLabel: "Branch",
    multiSelect: false,
    allowFreeText: true,
    options: [
      {
        value: "feat",
        label: "feat/design-system-library",
        description: "Has the catalog pages and no other changes.",
        recommended: true,
      },
      {
        value: "main",
        label: "main",
        description: "Opens the pull request from the default branch.",
      },
    ],
  },
];

export function QuestionFormExample() {
  const [result, setResult] = useState<string | null>(null);

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      <div className="rounded-2xl border border-border-hairline bg-surface-raised-solid px-4 py-3 shadow-card">
        <QuestionForm
          questions={QUESTIONS}
          disabled={false}
          cancelDisabled={false}
          cancelLabel="Skip"
          onSubmit={(answers) => setResult(JSON.stringify(answers))}
          onCancel={() => setResult("Skipped")}
        />
      </div>
      {result === null ? null : (
        <p className="font-mono text-xs break-all text-muted-foreground">
          {result}
        </p>
      )}
    </div>
  );
}
