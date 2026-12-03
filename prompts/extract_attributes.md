<!-- Placeholders: student_message, message_label, history, profile, rejected_attributes, validation_feedback -->
<!-- Workflow 2a. No system prompt. Code checks every source_text against the current message. -->

You are building a profile of a university student's values and working style from a career-mentoring chat.

Conversation before this message (for context only):
<history>
{history}
</history>

Active profile points:
<profile>
{profile}
</profile>

Points the student has rejected:
<rejected>
{rejected_attributes}
</rejected>

The student's new message (type: {message_label}):
<message>
{student_message}
</message>

Decide what this new message tells us about the student and how the profile should change.

What counts as a profile point:

- Values, motivations, interests, working style, preferred environment, strengths the student describes, and things they enjoy or dislike about work or study.
- Note down any dislikes / negative things about the user or their interests if relevant.
- One idea per point, written as a short statement about the student in under 20 words. Example: "Prefers working in small teams".
- Do not record personal characteristics such as gender, ethnicity, age, disability, religion, sexual orientation, nationality or family background, even if the student mentions them.

Actions:

- "add": a new point that is not already in the profile.
- "update": the message changes or sharpens an existing active point. Give its "id".
- "remove": the message says an existing active point is wrong. Give its "id", and put the point's current text in "attribute".
- If the message type is "correction", prefer "update" or "remove" on the relevant point over adding a new one.
- Do not re-add something that matches a rejected point unless the student clearly says it again in this message.
- Do not add duplicates of active points.
- If the message adds nothing new, return an empty list.

Rules for source_text (checked automatically):

- Copy it word for word from the student's new message above. Do not take it from earlier messages or from the profile.
- Use at least 8 characters: a phrase or sentence, not a single word.
- Do not paraphrase, fix spelling or add "...".

Problems found in your previous attempt (empty on the first attempt):
<feedback>
{validation_feedback}
</feedback>
If problems are listed, return a corrected full list: fix or drop each item mentioned, and keep the items that were fine.

Reply with JSON only, no other text:
{"attributes": [
{"action": "add", "attribute": "Prefers working in small teams", "source_text": "I like working with a few people"},
{"action": "update", "id": "A2", "attribute": "...", "source_text": "..."}
]}
Leave out "id" for "add". Return {"attributes": []} if nothing should change.
