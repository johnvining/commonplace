import mongoose, { Schema, Types } from 'mongoose'

// A long-lived personal access token for non-browser clients (the
// CLI). Only the SHA-256 hash is stored; the plaintext is returned
// once at creation. A token captures the user's tokenVersion then,
// so a password change or "log out everywhere" (which bumps that
// version) cuts every personal token off along with the JWTs.
// Individual tokens can also be revoked without disturbing the rest.
export interface ApiTokenDoc {
  _id: Types.ObjectId
  user: Types.ObjectId
  name: string
  prefix: string
  tokenHash: string
  tokenVersion: number
  expiresAt: Date
  lastUsedAt?: Date
  revokedAt?: Date
  createdAt: Date
  updatedAt: Date
}

const apiTokenSchema = new Schema<ApiTokenDoc>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'user', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    // Non-secret leading fragment ("cpat_abcd1234") so a token can
    // be identified in a list without revealing it.
    prefix: { type: String, required: true },
    tokenHash: { type: String, required: true, unique: true },
    tokenVersion: { type: Number, required: true, default: 0 },
    expiresAt: { type: Date, required: true },
    lastUsedAt: Date,
    revokedAt: Date,
  },
  { timestamps: true }
)

apiTokenSchema.index({ user: 1, createdAt: -1 })

export default mongoose.model<ApiTokenDoc>('apiToken', apiTokenSchema)
