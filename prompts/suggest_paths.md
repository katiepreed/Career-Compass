<!-- Placeholders: profile, degree, validation_feedback -->
<!-- Workflow 3c. Uses system.md. Gets NO chat history on purpose: paths must come from profile points only. -->

Student profile (each point has an ID in square brackets):
<profile>
{profile}
</profile>

Degree subject (may be empty): {degree}

Suggest 4 career paths that fit this profile.

- Base every path only on the profile points above. Do not assume anything else about the student.
- At least one path should go beyond the obvious careers for this degree subject. If no degree is given, go beyond the most obvious options.
- For each path, cite the IDs of the profile points that support it, such as "A1". Cite only IDs that appear above, and at least one per path.
- Title: a short name for the role or field, under 8 words.
- Description: 2-3 sentences of plain text, addressed to the student as "you". Say what the day-to-day work involves and why it fits the cited points.
- Make the paths genuinely different from each other.

Problems found in your previous attempt (empty on the first attempt):
<feedback>
{validation_feedback}
</feedback>
If problems are listed, return the full corrected set of paths.

Reply with JSON only, no other text:
{"paths": [
{"title": "...", "description": "...", "cited_attribute_ids": ["A1", "A4"]}
]}
