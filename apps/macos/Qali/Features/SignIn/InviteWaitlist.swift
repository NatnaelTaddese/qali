import ConvexMobile
import QaliDomain
import SwiftUI

/// What the sign-in card holds after the backend refuses a Google account
/// with no invite: the web login card's waitlist (apps/web
/// components/auth/join-waitlist.tsx). The invite-only line, a Gmail username
/// field with the domain fixed and the Join button inside it, and a way
/// back to Continue with Google for someone invited at another address.
struct InviteWaitlist: View {
  @Environment(AppModel.self) private var model
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.controlActiveState) private var controlActiveState

  @State private var username = ""
  @State private var submitting = false
  @State private var error: String?
  @State private var joined = false

  /// The field's height, and the gap the glass button keeps from its top,
  /// bottom and right edges (the web's 3.5px).
  private static let fieldHeight: CGFloat = 36
  private static let inset: CGFloat = 4

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      (Text("Qali is invite-only for now.")
        .font(.sans(TextSize.xs, .medium))
        .foregroundStyle(Palette.foreground)
        + Text(" That Google account doesn't have an invite yet. Join the waitlist and we'll email you when it does.")
        .font(.sans(TextSize.xs))
        .foregroundStyle(Palette.mutedForeground))
        .fixedSize(horizontal: false, vertical: true)

      if joined {
        (Text("You're on the waitlist.")
          .font(.sans(TextSize.xs, .medium))
          .foregroundStyle(Palette.foreground)
          + Text(" We'll email you when your invite is ready. Sign in with the Google account for that address.")
          .font(.sans(TextSize.xs))
          .foregroundStyle(Palette.mutedForeground))
          .fixedSize(horizontal: false, vertical: true)
          .transition(.opacity)
      } else {
        VStack(alignment: .leading, spacing: 6) {
          field
          if let error {
            Text(error)
              .font(.sans(TextSize.xs))
              .foregroundStyle(Palette.destructive)
              .padding(.leading, 12)
              .transition(.opacity)
          }
        }
      }

      Button("Use a different Google account") {
        model.inviteRequired = false
      }
      .buttonStyle(.plain)
      .font(.sans(TextSize.xs))
      .foregroundStyle(Palette.mutedForeground)
      .underline()
      .pointerStyle(.link)
    }
    .animation(.easeInOut(duration: 0.2), value: joined)
    .animation(.easeInOut(duration: 0.2), value: error)
  }

  private var field: some View {
    HStack(spacing: 8) {
      TextField("username", text: $username)
        .textFieldStyle(.plain)
        .font(.sans(TextSize.sm))
        .textContentType(.username)
        .autocorrectionDisabled()
        .onSubmit(submit)
        .onChange(of: username) { error = nil }
        .disabled(submitting)
        .accessibilityLabel("Gmail username")
      Text("@\(gmailDomain)")
        .font(.sans(TextSize.sm, .medium))
        .foregroundStyle(Palette.mutedForeground)
      joinButton
    }
    .padding(.leading, 12)
    .padding(.trailing, Self.inset)
    .frame(height: Self.fieldHeight)
    .background(Palette.input.opacity(0.5), in: Capsule())
    .overlay {
      if error != nil {
        Capsule().strokeBorder(Palette.destructive, lineWidth: 1)
      }
    }
  }

  /// The sign-in card's primary action, as Continue with Google is: a
  /// prominent Liquid Glass button in the primary tint, sized to sit inside
  /// the field.
  private var joinButton: some View {
    Button(action: submit) {
      HStack(spacing: 6) {
        if submitting {
          ProgressView()
            .controlSize(.mini)
            // The button is the inverse of the window, so the spinner is
            // drawn for the opposite scheme (as in SignInView).
            .environment(\.colorScheme, buttonIsTinted == (colorScheme == .dark) ? .light : .dark)
        }
        Text("Join waitlist")
          .font(.sans(TextSize.xs, .medium))
      }
      .foregroundStyle(buttonIsTinted ? Palette.primaryForeground : Palette.foreground)
    }
    .buttonStyle(.glassProminent)
    .buttonBorderShape(.capsule)
    .controlSize(.large)
    .tint(Palette.primary)
    .disabled(submitting)
  }

  /// A prominent button drops its tint while its window is in the
  /// background, and its label has to follow (see SignInView).
  private var buttonIsTinted: Bool {
    controlActiveState != .inactive
  }

  private func submit() {
    guard !submitting else { return }
    switch gmailAddress(from: username) {
    case .invalid(let message):
      error = message
    case .address(let email):
      error = nil
      submitting = true
      Task {
        defer { submitting = false }
        do {
          try await model.joinWaitlist(email: email)
          joined = true
        } catch ClientError.ConvexError(let data) where data.contains("WAITLIST_RATE_LIMIT") {
          error = "Too many sign-ups right now. Please try again in a bit."
        } catch {
          self.error = "Couldn't add you to the waitlist. Please try again."
        }
      }
    }
  }
}
