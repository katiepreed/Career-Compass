<!-- Placeholders: student_message, history, profile -->
<!-- Workflow 1. Sent with no system prompt. Must return {"label": ..., "reason": ...} -->

You are classifying one message from a student in a career-mentoring chat.

Conversation so far (may be empty):
<history>
{history}
</history>

The student's current profile (may be empty):
<profile>
{profile}
</profile>

The student's new message:
<message>
{student_message}
</message>

Choose exactly one label:

- "answer": the student tells the mentor something about themselves, for example by answering a question or sharing likes, dislikes, experiences or preferences.
- "correction": the student changes or takes back something they said earlier, or says a profile point is wrong. Examples: "actually, I don't mind working alone", "no, that's not right".
- "question": the student is mainly asking the mentor something (about careers, the process, or what to do next) and shares no new information about themselves.

If a message both shares information and asks a question, choose "answer" or "correction".
If you are unsure, choose "answer".

Reply with JSON only, no other text:
{"label": "answer", "reason": "one short sentence"}
