<!-- Placeholders: profile, paths, reactions, history, degree -->
<!-- Workflow 4. Uses system.md. -->

Student profile:
<profile>
{profile}
</profile>

Career paths that were suggested:
<paths>
{paths}
</paths>

The student's reactions to each path:
<reactions>
{reactions}
</reactions>

Conversation:
<history>
{history}
</history>

Degree subject (may be empty): {degree}

Write a short closing summary for the student, plus questions they can take to a careers advisor.

summary: 4-6 sentences of plain text, addressed to the student as "you". Reflect back what matters most to them, which paths interested them and why, and anything they were unsure about. Use their own reactions and reasons where they gave them. Do not introduce new career suggestions.

advisor_questions: 3-5 specific questions the student could ask a careers advisor. Base them on the paths they reacted to and any gaps that came up, such as how to try out a path, what experience to get, or which modules or skills would help. Write each as one sentence in the student's voice, for example "How could I...".

Reply with JSON only, no other text:
{"summary": "...", "advisor_questions": ["...", "..."]}
