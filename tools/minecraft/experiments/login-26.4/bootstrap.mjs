// Experimental 26.4 login transport transition, deliberately not imported by the playable client.
// Official ClientHandshakePacketListenerImpl: inbound options, old-transport acknowledgement, outbound options.
export class LoginOptions26_4 {
  #pendingThreshold
  #finished = false
  constructor({ inboundCompression, sendAcknowledgement, outboundCompression }) {
    this.inboundCompression = inboundCompression
    this.sendAcknowledgement = sendAcknowledgement
    this.outboundCompression = outboundCompression
  }
  compression(threshold) {
    if (this.#finished || !Number.isInteger(threshold) || threshold < 0) throw new Error('Invalid 26.4 pending compression threshold')
    this.#pendingThreshold = threshold
  }
  apply(options) { this.#transition(options, 'options_applied') }
  finish(options) { this.#transition(options, 'login_acknowledged'); this.#finished = true }
  #transition(options, acknowledgement) {
    if (this.#finished) throw new Error('26.4 login already finished')
    if (!Number.isInteger(options) || options < 0 || (options & ~3)) throw new Error('Unknown 26.4 connection options')
    // Encryption needs the new key exchange and separate directional ciphers; never silently acknowledge it.
    if (options & 1) throw new Error('26.4 encryption is outside this offline bootstrap experiment')
    const threshold = this.#pendingThreshold
    if ((options & 2) && threshold === undefined) throw new Error('26.4 compression requested before SETUP_COMPRESSION')
    if (options & 2) this.inboundCompression(threshold)
    // Contract: serialize/enqueue this acknowledgement synchronously using the current OUTBOUND transport.
    this.sendAcknowledgement(acknowledgement)
    if (options & 2) this.outboundCompression(threshold)
  }
}
