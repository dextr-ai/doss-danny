// The Dextr voice stack: how every Danny sounds and takes turns on Vapi.
// Taken from the live Contigo Ranch assistant (Dec 2026). Hotels can override model, voice and
// transcriber in hotel.yaml (vapi.*); everything else here is shared.

export const VOICE_PROFILE = {
  transcriber: { provider: 'deepgram', model: 'nova-3', language: 'en' }, // ~330ms, 2.7% WER
  // Deepgram keyterm prompting (Nova 3): phrases every hotel call uses. Hotels add their own in
  // hotel.yaml voice.keyterms (hotel and room names). Added after a real call heard "chicken" for "check-in".
  keyterms: ['check-in', 'check-out', 'reservation', 'confirmation number', 'pet fee', 'deposit', 'cancellation', 'RV site'],
  model: { provider: 'openai', model: 'gpt-4.1', temperature: 0.3 }, // ~690ms
  voice: { provider: 'vapi', voiceId: 'Elliot', version: '1' }, // ~480ms
  startSpeakingPlan: { waitSeconds: 0.4, smartEndpointingEnabled: 'livekit' },
  stopSpeakingPlan: { numWords: 1, voiceSeconds: 0.1 },
  backgroundDenoisingEnabled: true,
  backgroundSound: 'off',
  silenceTimeoutSeconds: 300,
  maxDurationSeconds: 900,
  messagePlan: {
    idleMessages: ["Let me know if there's anything you need.", "I'm still here if you need assistance."],
    idleTimeoutSeconds: 20,
  },
  voicemailMessage: "Please call back when you're available.",
  artifactPlan: { recordingFormat: 'mp3' },
} as const;
