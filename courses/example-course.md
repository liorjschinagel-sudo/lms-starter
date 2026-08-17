---
title: Ticket Triage Basics
audience: [support-agent, support-lead]
pass_threshold: 80
---

This course teaches new agents how tickets move through Acme Desk, a support
tool invented for this example. Every rule, screenshot, and number in here is
illustrative. Text before the first module heading, like this paragraph, is
the course introduction.

## Reading the Queue

Every ticket lands in the intake queue with zero or more tags. Tags come from
the customer form and from the auto tagger, and both can be wrong. Your first
job is not to answer the ticket, it is to confirm the tags.

MEDIA[assets/triage-board.png]

The board sorts by age within priority. Priority comes from tags, not from how
upset the customer sounds. An angry ticket about a typo is still a typo.

### Quiz

Q: A ticket arrives tagged both billing and outage. Which tag decides its queue?
- [ ] billing, because money problems always come first
- [x] outage, because incident tags outrank everything else
- [ ] whichever tag the customer picked in the form
- [ ] neither, mixed tags always route to the general queue

Q: Who sets the tags on a new ticket?
- [ ] agents only, tags are a triage output
- [x] the customer form and the auto tagger, and both can be wrong
- [ ] the auto tagger only, the form has no tag field
- [ ] the on-call lead during morning review

## Escalation Rules

Escalate when the fix needs access you do not have, not when the ticket is
hard. Hard tickets are the job. An escalation without a written summary of
what you already tried gets bounced back, and that round trip costs the
customer more time than doing it right the first time.

### Quiz

Q: When do you escalate a ticket?
- [ ] when the customer asks for a manager
- [ ] when the ticket has been open for more than a day
- [x] when the fix needs access you do not have
- [ ] when you have spent more than an hour on it

## Refunds and Credits

Refunds go back to the original payment method and need lead approval above
50 credits. Account credit is instant and any agent can grant up to 50. When
in doubt, credit first and refund after approval: the customer sees the
credit immediately, which buys time while the refund clears review.

MEDIA[assets/refund-flow.png]

### Quiz

Q: A customer wants 30 credits back for a duplicate charge. What can you do right now?
- [x] grant 30 in account credit yourself, it is under the limit
- [ ] nothing, all money movement needs a lead
- [ ] refund the card directly, duplicate charges skip approval
- [ ] open an escalation, billing owns all credits

Q: Why credit first and refund after approval?
- [ ] credits cost the company less than refunds
- [x] the customer sees the credit immediately while the refund clears review
- [ ] refunds are only processed in nightly batches
- [ ] a credit is required before any refund can be filed
