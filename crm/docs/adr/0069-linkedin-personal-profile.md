# ADR 0069: Post to a LinkedIn personal profile with a second app

Date: 2026-12-21 · Status: accepted

## Context

LinkedIn posting (ADR 0047) signs in with the business's own developer app approved for the
**Community Management API** and posts as a company page (`urn:li:organization:{id}`). LinkedIn
only approves that product for an app whose company page is verified, and a business whose page
cannot be verified has no automatic LinkedIn posting at all. LinkedIn personal profiles were a
manual destination only.

LinkedIn requires the Community Management API to be the **only** product on its app, so the
member products cannot be added to the same app.

Checked on 2026-12-21 against learn.microsoft.com/linkedin (Share on LinkedIn, Posts API, Sign In
with LinkedIn using OpenID Connect):

- **Share on LinkedIn** is self-serve and grants `w_member_social`: create posts, comments and
  likes as the signed-in member. Posts use `author: urn:li:person:{id}`.
- **Sign In with LinkedIn using OpenID Connect** grants `openid` and `profile`;
  `GET https://api.linkedin.com/v2/userinfo` returns `sub`, the member id in `urn:li:person:{sub}`,
  with the name and picture.
- Reading a member's posts and comments needs `r_member_social`, which LinkedIn reserves for
  approved partners.
- Member tokens last 60 days; Share on LinkedIn apps get no refresh token.

## Decision

- A business can save a **second LinkedIn developer app**, the personal-profile app, next to the
  company-page app. `social_oauth_apps` gets a `kind` column (`default`, or `profile` for this app)
  in the primary key (migration 0046). Its secret is encrypted under its own context
  `social_app.linkedin_profile`. The company-page app is untouched.
- A new sign-in route `linkedin_profile` (`/api/v1/social/oauth/linkedin_profile/start` and
  `/callback`) asks for `openid profile w_member_social`, finds the member with `userinfo`, and
  saves a `linkedin` account with `settings.kind = "profile"` and the member id as external id.
  Everything keyed on the platform (formats, image size, caption limit, scheduling, publishing
  history) works for it unchanged.
- The LinkedIn adapter posts as `urn:li:person:{id}` for a profile (Images API owner and Posts API
  author), with the same `/rest` calls and `LinkedIn-Version` header as company pages.
- Profiles are not polled: without `r_member_social` there are no comments to read, so the account
  shows "Personal profile" and "Posting" instead of "Receiving".
- With no refresh token, the profile shows "Sign in again" when the 60 days end; Connect my
  profile signs in again.
- Settings > Social media > LinkedIn shows two parts: Company page (existing) and Personal profile
  (Add profile app, Connect my profile), each with its own redirect URL. English and Arabic.

## Consequences

- Businesses whose company page cannot be verified can still post to LinkedIn from the CRM, as a
  person. Comments on those posts are answered on LinkedIn itself.
- Each business keeps its own apps and its own choice: page, profile or both.
- The person must sign in again every 60 days.
