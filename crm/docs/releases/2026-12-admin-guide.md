# Admin guide: social media management and lead automation

## Social media management

1. **Connect accounts** in Settings → Social media (unchanged). They appear under Social media
   management → Connected accounts as "Automatic" or "By hand".
2. **Add manual destinations** (Connected accounts → Manual destinations) for Facebook Groups,
   LinkedIn groups or your personal LinkedIn profile, TikTok, Pinterest, YouTube, Snapchat,
   WhatsApp Channel or Status: a name and the link. Each kind says why it is by hand.
3. **Make publishing groups** (Publishing groups): e.g. "All UAE pages" = the Facebook Page, the
   Instagram account and two Facebook Groups.
4. **Set the publishing rules** (Connected accounts → Publishing rules): gap between posts,
   daily maximum, no repeats within n hours, catch-up after downtime, time zone, and whether
   posts need an approver.
5. **Build the library** (Content library → New content): title, caption, hashtags, links, tags,
   then add photos (JPEG, PNG, WebP up to 15 MB) and MP4 videos (up to 200 MB). Mark it
   "Ready to publish". Save reusable ones as templates.
6. **Create a post** (Create post or Schedule on a card): choose groups, accounts or
   destinations, press "Check where it goes", then publish now, schedule, repeat, create
   reminders (by hand) or save a draft. Social Media Managers and admins approve at once; others
   wait for approval.
7. **Watch it**: Publishing calendar (drag to move), Recurring schedules (pause, resume, edit,
   stop), Publishing history (Try again on failures), Dashboard. People who scheduled or approve
   get a phone notification for failures and for by-hand tasks 15 minutes before.
8. **By-hand tasks** (Connected accounts → To post by hand): Copy caption, download files, Open
   destination, post it there, paste the post's link and press "Mark as posted".

## Lead automation

Routing stays **off** until you switch it on, so nothing changes on the day of the upgrade.

1. **Teams** (Distribution settings → Assignment teams): name, department, how leads are shared
   (direct, round robin, weighted, least workload, skills) and the consultants with their weight,
   capacity, languages, countries and services. Keep "Skip people on leave today" on.
2. **Campaign mapping**: enter the ad account IDs and a Meta System User token with `ads_read`,
   press "Sync now", then "Map to a team" next to a campaign, ad set, ad or form. IDs keep
   matching when an ad is renamed.
3. **WhatsApp mapping**: rules by the number written to, the ad clicked (its headline), or words
   in the first message (e.g. "golden visa, residency").
4. **Assignment rules**: anything else (country, language, service, UTM, website source).
   Use **Test** with a sample lead before switching a rule on.
5. **Distribution settings → Routing settings**: order of checks, keep returning customers with
   their consultant, the default team (or the unassigned queue), what happens outside working
   hours, working days and hours, the repeat window and which client statuses count as won.
   Then tick **Assign new leads automatically** and save.
6. **Escalation rules**: e.g. "Reply in 15 minutes → reassign and notify the sales manager, at
   most twice".
7. **Daily work**: Unassigned leads (assign with a reason), Assignment logs, Assignment dashboard.
8. **Websites and landing pages**: create an intake key (shown once) and give the developer the
   API description in docs/integrations/meta-lead-routing.md.

To go back to the earlier sharing at any time, untick "Assign new leads automatically".

## Roles

| Role                                | Social media management | Lead automation                     |
| ----------------------------------- | ----------------------- | ----------------------------------- |
| Founder (Super Admin), Owner, Admin | everything              | everything                          |
| Social Media Manager                | everything              | –                                   |
| Marketing Manager                   | everything              | view, manage rules and teams        |
| Sales Manager                       | –                       | view, manage, assign (all)          |
| Department Manager, Team leader     | –                       | view and assign in their department |
| Consultant (Staff)                  | –                       | – (receives leads)                  |
