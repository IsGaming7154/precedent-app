# Precedent: judge setup (about 10 minutes)

**Demo video (4 min):** https://youtu.be/TvYMZtH3ZNs

[![Precedent demo video](https://img.youtube.com/vi/TvYMZtH3ZNs/hqdefault.jpg)](https://youtu.be/TvYMZtH3ZNs)

**1. Install link** (open it while signed in to your site):

```
https://developer.atlassian.com/console/install/c10ab68f-7e2d-45c0-80b1-45935c2320bc?signature=AYABeHtg8vYbnnTQI%2Fywi67H4RAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBBaZ1KgneOnkKkN%2BpI52lawAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKnxlYMZucottjWOuwIBEIA71Zx61qbwH7%2Fv%2FlKQMOi3HJoL2pWEtG6TN%2BFLqYsCLJc8lXkRSVOMcd4f9wb7PberxCibEk2Z8%2FDxu0UAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEe0cXV2AE3fkV8FWLIjEd9AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMrToctnR98a3exxjMAgEQgDt%2FC3pdxFqoQ0YJ%2B51m8dWuao5G%2FEXZ71aVGJRTO1w89dE%2B2SGRMQmUpiEg8GJt5RVaFxKQhwPSFC%2F0wgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYC6%2Fn5QitL1NWs6LtuAyM0AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwUuWOPT999XkaHViUCARCAO7Vv4wgbTYdvb8f9YPkvA1fNHMtCn55P3364yTWjP1kp2qCX8V59zTPPEJ9Lo79oXl7IS6eU1a28v8jAAgAAAAAMAAAQAAAAAAAAAAAAAAAAAHZ5OOf1Tvh3GLu%2Fb1aIqT3%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLMJFgsxdJ9D%2FSpvbPZl6ELn0F6sjpFh9aauYyR8BhcIXCdAY1qrC43y0VrDVFWHZpViDZQKTnQSVbBJcXBxtGxQkM%3D&product=jira&product=confluence
```

**2. Site.** A Forge demo site (`forge site provision`), or any Jira + Confluence site with Rovo. Free sites and the old Cloud Developer Bundle have no Rovo.

**3. Install as an org admin.** Teamwork Graph scopes need one. Pick your site and approve. It takes 1–2 minutes.

**4. Jira settings → Apps → Precedent.** Click **Load demo workspace** and wait for "Done". Under **Gate**, click **Add to workflow** next to Kestrel Mobile (KMOB). If it can't, it says why. Then follow the manual steps on that page.

**5. Wait about 5 minutes.** Teamwork Graph indexes new issues after a few minutes. Until then the owner lens uses Jira.

**6. Open KMOB-1** ("Replace mobile REST API with a GraphQL gateway"). Try to move it to **In Progress**: the gate blocks it. In the **Precedent** panel, click **Grill this epic**. Rovo chat opens. When Rovo asks to review "Save verdict", click **Confirm**.

**7. What you'll see.** Past decisions (ADR-007, trusted), overlapping work (the KAPI payload epic) and a past incident (INC-42), each with Accept / Update / Override. Override needs a reason. It writes a new decision, supersedes ADR-007 and mentions its owner. Edit the epic and re-grill: an incident you fixed closes as *fixed*. When nothing is open, the gate lets KMOB-1 through. Then **Generate Context Brief**. In Rovo, ask "What did we decide about the mobile API?".
On a one-user site, owners come from Jira. You are the component lead, and you wrote the epic, so no owner conflict appears.
The video shows the Teamwork Graph owner path on a site with a real team.

**8. Optional: use Precedent from any MCP client.** In Atlassian Administration, go to **Apps → Sites → your site → Connected apps → Precedent → View app details**. Under **Tools**, click **Enable tools**. Then add `https://mcp.atlassian.com/forge/c10ab68f-7e2d-45c0-80b1-45935c2320bc` as a remote MCP server in your client. In Claude Code, that's `claude mcp add --transport http precedent <that URL>`, then `/mcp` to sign in and pick your site. Ask "What did we decide about the mobile API?". Five read-only tools are exposed. Writes stay with the Precedent agent in Rovo, where a person confirms each one. The open skill file is [skills/precedent-decisions/SKILL.md](skills/precedent-decisions/SKILL.md).

**9. What is real**

| Part | Real? |
|---|---|
| Rovo agent | Real Forge `rovo:agent`. Rovo does the reasoning; Precedent calls no LLM of its own. |
| Four lenses (decisions, duplicates, owners, incidents) | Real. The evidence comes from your site's Jira and Confluence, and saved verdicts are checked against it. |
| Teamwork Graph | Real, read-only. Owners come from the teams linked to a project. If it's empty or errors, Precedent uses Jira, and the card names the source. |
| Gate | A real Jira workflow validator. |
| Context Brief | A real Confluence page, linked from the epic. |
| Reusable actions and MCP | Real `rovo:skill` and `rovo:mcp`. Read-only tools for agents built in Rovo Studio. |
| Kestrel | A fictional payments company: demo data loaded into your site. Reset it from the same admin page. |
