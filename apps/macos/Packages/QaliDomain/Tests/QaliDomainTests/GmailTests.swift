import Testing
@testable import QaliDomain

// Port of gmail.test.ts.

@Suite struct GmailAddressTests {
  @Test func addsTheDomainToABareUsername() {
    #expect(gmailAddress(from: "  Jane.Doe ") == .address("jane.doe@gmail.com"))
  }

  @Test func acceptsAPastedGmailOrGooglemailAddress() {
    #expect(gmailAddress(from: "jane@gmail.com") == .address("jane@gmail.com"))
    #expect(gmailAddress(from: "jane@googlemail.com") == .address("jane@gmail.com"))
  }

  @Test func refusesOtherDomains() {
    #expect(gmailAddress(from: "jane@outlook.com") == .invalid("Only Gmail addresses can join for now."))
  }

  @Test func refusesAnEmptyOrMalformedUsername() {
    for value in ["", "   ", "bad name", "@gmail.com", ".jane", "jane!"] {
      #expect(gmailAddress(from: value) == .invalid("Enter your Gmail username."), "\(value)")
    }
  }
}
