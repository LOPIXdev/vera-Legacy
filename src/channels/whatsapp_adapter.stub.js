'use strict';

// WhatsApp adapter — STUB ONLY in V0.1.
//
// Future plan:
//   - One general VERA WhatsApp number receives messages from many users.
//   - Each WhatsApp identity (wa_id / provider user id) is mapped to
//     exactly one VERA user via auth/linked_identities.json.
//   - Onboarding is via a one-time invite/link code, not username/password.
//   - Voice/audio messages will be downloaded and transcribed via
//     channels/whatsapp_media.stub.js + a future transcription layer; the
//     resulting text is then handed to message_processor with
//     messageType='audio'.
//   - The provider is intentionally undecided in V0.1: it may end up being
//     WhatsApp Business Cloud API (Meta) or Twilio's WhatsApp API. The
//     adapter contract is provider-neutral.
//
// V0.1 rules:
//   - DO NOT make any HTTP requests.
//   - DO NOT load Twilio / Meta credentials.
//   - DO NOT register webhooks.
//   - The functions below throw on call so accidental use surfaces clearly.

function handleIncomingPayload(/* payload */) {
  throw new Error('whatsapp_adapter.stub: live WhatsApp ingestion is disabled in VERA V0.1');
}

function sendReply(/* { to, text } */) {
  throw new Error('whatsapp_adapter.stub: live WhatsApp send is disabled in VERA V0.1');
}

function describeFutureInterface() {
  return {
    expectedFlow: [
      'Receive provider webhook payload.',
      'Extract wa_id / provider identity.',
      'Detect messageType: text | audio | future_media.',
      'If audio, hand off to whatsapp_media.stub for download + transcription.',
      'Resolve user via auth.resolveUserByIdentity(provider, providerUserId).',
      'If unlinked, ask for invite code (responses.inviteCodePrompt).',
      'Hand normalized text to message_processor.processMessage().',
      'Send response back via sendReply().'
    ],
    notes: [
      'V0.1 must stay channel-independent.',
      'No credentials in V0.1.',
      'No outbound HTTP in V0.1.'
    ]
  };
}

module.exports = { handleIncomingPayload, sendReply, describeFutureInterface };
