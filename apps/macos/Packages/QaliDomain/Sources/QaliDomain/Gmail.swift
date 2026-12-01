// Port of packages/domain/src/gmail.ts: the Gmail-only waitlist input. Sign-in
// is Google-only and, for now, only Gmail accounts are invited, so the
// waitlist fields take a username and fix the domain.

public let gmailDomain = "gmail.com"

private let gmailDomains: Set<String> = [gmailDomain, "googlemail.com"]

/// What a typed waitlist entry resolves to: the full Gmail address, or the
/// message to show under the field.
public enum GmailAddressResult: Equatable, Sendable {
  case address(String)
  case invalid(String)
}

/// The full Gmail address for what was typed. Accepts a bare username or a
/// pasted Gmail/googlemail address; anything else is refused with the same
/// wording as the web.
public func gmailAddress(from value: String) -> GmailAddressResult {
  var username = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if let at = username.lastIndex(of: "@") {
    guard gmailDomains.contains(String(username[username.index(after: at)...])) else {
      return .invalid("Only Gmail addresses can join for now.")
    }
    username = String(username[..<at])
  }
  guard isGmailUsername(username) else {
    return .invalid("Enter your Gmail username.")
  }
  return .address("\(username)@\(gmailDomain)")
}

/// `^[a-z0-9][a-z0-9.+]{0,63}$`, as the web's GMAIL_USERNAME.
private func isGmailUsername(_ value: String) -> Bool {
  guard (1...64).contains(value.count), let first = value.first, isLowerAlnum(first) else {
    return false
  }
  return value.dropFirst().allSatisfy { isLowerAlnum($0) || $0 == "." || $0 == "+" }
}

private func isLowerAlnum(_ c: Character) -> Bool {
  c.isASCII && (c.isLowercase || c.isNumber)
}
