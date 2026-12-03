<!-- Placeholders: profile, history -->
<!-- Workflow 3a. No system prompt. Only called once the profile has MIN_ATTRIBUTES_FOR_PATHS active points. -->

You are checking whether a career mentor knows enough about a student to suggest some career paths.

Student profile:
<profile>
{profile}
</profile>

Conversation so far:
<history>
{history}
</history>

Answer "enough" only if the profile gives an example for each of the following:

- what kinds of tasks or problems they enjoy
- how they like to work (alone or with others, structure or variety, pace)
- what industry they are interested in
- what they have prior experience in
- the environment they want (setting, size, remote or in person)
- what matters to them (values, motivations, impact)
- strengths or skills they have
- hobbies they have (ask about something outside their degree / work)

Reply with JSON only, no other text:
{"enough": true, "reason": "one short sentence naming the areas covered or missing"}
