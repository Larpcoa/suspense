# Suspense roadmap

Every item from the feature list, grouped into batches. `[x]` shipped, `[ ]` to do, `[-]` won't do (reason given).

## Batch 1: messaging, DMs, notifications
- [x] Markdown: headers, lists, subtext, masked links, syntax-highlighted code blocks
- [x] Timestamps in each reader's time zone (`<t:unix:style>`)
- [x] Link previews / embeds
- [x] @everyone / @here, channel links (#channel)
- [x] Slash command menu with autocomplete
- [x] Silent messages
- [x] Scheduled messages
- [x] Spoiler images, alt text, image galleries
- [x] Voice messages with waveform
- [x] Polls with end time and results
- [x] Super reactions
- [x] Reply ping on/off
- [x] Threads
- [x] Forward messages
- [x] Pins + pinned list
- [x] Search with filters (from:, in:, has:, before:, after:, mentions:)
- [x] Jump to first unread, mark as unread
- [x] Saved messages + remind me
- [x] Copy message link / ID, message links jump to the message
- [x] Notification levels per server/channel, mute for a set time
- [x] Online / idle / DND / invisible, custom status with emoji + expiry
- [x] Mentions inbox
- [x] Group DMs (up to 10)
- [x] Message requests from strangers
- [x] Friends: add, pending, online, blocked; blocking
- [x] Read receipts (DMs/groups, can be turned off)
- [x] Privacy settings (who can DM you, read receipts, hide typing), quiet hours, quick switcher, keyboard shortcuts, developer mode
- [x] Drafts per channel, typing indicators, unread badges, edit/delete, reactions, replies, GIFs, custom emoji, file uploads

## Batch 2: servers, roles, community
- [x] Server banner, description, invite splash
- [x] Categories, drag-and-drop ordering, "Move to"
- [x] Announcement, forum (tags, sorting, guidelines), media channels
- [x] Stage channels (done in batch 3)
- [x] Slowmode, age-restricted flag
- [x] Server folders with names + colors, server templates
- [x] Roles: colors (incl. gradient), icons, order, hoisting, ~40 permissions, per-channel overrides
- [x] Invite expiry + max uses, vanity URLs
- [x] Rules screening, onboarding questions, welcome screen, server guide
- [x] Server discovery, server tags
- [x] Events with RSVP
- [x] Follow announcement channels across servers
- [x] Soundboard (done in batch 3)
- [x] Server insights
- [x] Clan tags

## Batch 3: voice, video, streaming
- [x] Voice channels, DM calls, screen share, per-user volume, mute/deafen, echo cancellation, noise suppression, auto gain
- [x] Group calls in group DMs
- [x] Push-to-talk (rebindable key or mouse button, release delay; forced when a role lacks Voice activity)
- [x] Server mute/deafen, move, disconnect (moderators)
- [x] Watch multiple streams, spotlight, stream previews, Go Live quality (resolution, fps, audio)
- [x] Stage channels (speakers, audience, raise hand)
- [x] Voice channel status
- [x] Activities: Watch Together, Sketch, Four in a Row
- [x] Background blur, camera filters
- [ ] SFU for bigger calls (mesh caps calls at 10; needs a Cloudflare Realtime app)
- [x] Device icons, soundboard

## Batch 4: profiles, customization
- [x] Banner, pronouns, profile theme colors, per-server avatar
- [x] Avatar decorations, profile effects, nameplates
- [x] Connected accounts
- [x] Badges
- [x] Rich presence (now playing)
- [x] Mutual servers/friends, friend nicknames, private notes
- [x] Multi-account switching
- [x] AMOLED + color themes, custom CSS, custom app icons
- [x] Compact/cozy, font size, zoom, reduced motion, saturation, TTS
- [x] Keybinds editor, streamer mode, language

## Batch 5: moderation + safety
- [x] Ban (with purge), timeout, warn
- [x] AutoMod: keywords, regex, spam, mention spam, name filters; actions
- [x] Audit log
- [x] Verification levels, explicit image filter, DM spam filter
  - Media filter is rule-based blurring (by role or for strangers in DMs); real NSFW detection needs a classifier
- [x] Raid protection, pause invites/DMs
- [x] Reports (server mods; platform queue at GET /api/reports for usernames in the ADMINS var)
- [x] Member search, bulk ban, mod view
- [x] 2FA for mods (TOTP + backup codes, per-server requirement)

## Batch 6: developer platform + built-in bot features
- [x] Bot accounts, OAuth invite with permissions
- [x] Slash/user/message commands, autocomplete
- [x] Buttons, select menus, modals, rich embeds, components
- [x] Webhooks
- [x] Gateway events + intents, rate limits
- [x] Bot voice
- [x] Built-in: join-to-create voice, leveling, welcome cards, reaction/button roles, tickets, giveaways, starboard, reminders, birthdays, logging, counters, AFK, tags/auto-responders, economy, trivia/games, translate, TTS

## Batch 7: privacy + encryption
- [x] End-to-end encryption for DMs and group DMs (on automatically once everyone has keys), opt-in per server channel (up to 250 members). Per-message keys wrapped per recipient with P-256 ECDH + HKDF + AES-256-GCM, signed with ECDSA. Not MLS.
- [x] Verified calls (DTLS fingerprints signed by each person's key)
- [x] Disappearing messages, view-once media
- [x] Safety numbers, key-change warnings, device linking, encrypted recovery backup
- [x] Sign in with Google, phone sign-in, email confirmation (built; switched on once the provider keys are set)

## Batch 8: from other apps
- [x] Stories (24h, friends only, sealed when every friend has keys; views + reactions)
- [x] Live location (DMs, up to 8 h, sealed in encrypted chats), check-ins with missed alerts
- [x] Translation (batch 6)
- [x] Chat themes, message effects (confetti, balloons, fireworks, hearts, lasers, slam)
- [x] Broadcast channels (announcement channels + following, batch 2)
- [x] Quick replies, away auto-replies, DM labels + filter
- [x] Canvases with checklists (sealed in encrypted chats)
- [x] AI catch-up for channels, DMs and threads (not for encrypted chats)
- [x] Installable web app (PWA) with custom app icons (batch 4)
- [ ] Communities (groups of servers)
- [ ] Workflow builder
- [ ] Native desktop + mobile apps
- [ ] Home screen widgets: write a note that shows on a friend's home screen (needs the native iOS/Android apps)

## Won't do
- [-] Nitro paywall, shop, orbs, quests, boosts (nothing is paywalled; perks are free)
- [-] FakeNitro, SpotifyCrack (piracy / pointless when nothing is paywalled)
- [-] MessageLogger, snipe of deleted messages (conflicts with E2E and privacy)
- [-] Console voice, VR, satellite messaging (platform deals / hardware)
- [-] Payments, paid roles/subscriptions, catalogs (needs a registered business + KYC)
- [-] Roblox verification, Pokémon/anime collecting clones (third-party IP)
- [-] Office co-editing
