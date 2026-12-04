namespace DeepSprout.Web.Models;

public sealed record LegalSection(string Id, string Title, string Text);

public sealed record LegalDocument(string Title, string Subtitle, string Introduction, LegalSection[] Sections)
{
    public static LegalDocument Terms { get; } = new(
        "Terms of Service",
        "A shared understanding for a healthier digital journey.",
        "These draft terms explain what to expect from DeepSprout and the responsibilities that come with using a personal account or representing an institution.",
        [
            new("acceptance", "Acceptance of terms", "The terms apply to DeepSprout accounts, partner workspaces, community features and optional tools. Participation in an activity may also involve rules set by its organizer."),
            new("about", "About DeepSprout", "DeepSprout supports healthier digital habits through focus practice, personal planning, browser tools and opportunities to take part in real-world activities."),
            new("eligibility", "Eligibility and age requirements", "Eligibility can depend on age, local requirements and the activity. Obtain any required parent or guardian permission before participating. The service-wide minimum age is pending confirmation."),
            new("accounts", "Accounts and security", "Use accurate information, keep your credentials secure and report suspected unauthorized access. Use an institution workspace only when you have authority to represent it."),
            new("recovery", "Personal Recovery Journey", "Your Recovery Plan offers suggestions that you can adapt to your goals and schedule. Progress varies from person to person, and DeepSprout cannot guarantee a change in behavior, attention or wellbeing."),
            new("wellbeing", "Wellbeing and practice", "DeepSprout provides educational and digital wellbeing tools. Practices, scores, insights and recovery plans cannot diagnose, treat, cure or prevent medical or psychological conditions. Seek qualified care for medical or mental health advice."),
            new("digital-shield", "Digital Shield", "Digital Shield provides optional website restrictions and usage reminders. Coverage depends on the supported browser, selected websites and granted permissions. It cannot cover other applications or devices."),
            new("community", "Community guidelines", "Respect other members and their privacy. Use in-product reporting tools for harassment, unsafe content or other concerns. Moderators may review reports and act on content that breaks community rules."),
            new("institutions", "Institutions and partners", "Representatives must provide accurate verification information and manage access within their institution. Coaches and supervisors must use assigned permissions only for their participation and oversight duties."),
            new("initiatives", "Initiatives and events", "Read the organizer’s eligibility, schedule and participation rules before applying or joining. Follow staff instructions during sessions and respect the other participants."),
            new("outdoor-safety", "Outdoor activities and safety", "Organizing institutions are responsible for supervision, safety arrangements, applicable permits and participant requirements for trips, camps and outdoor activities. Institution verification does not guarantee the safety or quality of an activity."),
            new("bookings", "Bookings and cancellations", "Check your booking status and the organizer’s instructions before attending. A waiting-list place is subject to availability. Use the booking controls to cancel where available, and check the activity details for deadlines or attendance rules."),
            new("garden", "Garden and progress", "Garden growth and virtual achievements reflect eligible actions and recorded participation. They have meaning within DeepSprout and do not measure clinical recovery or personal worth."),
            new("payments", "Subscriptions and payments", "If paid features become available, check the price, renewal, cancellation and refund terms displayed before purchase. This draft establishes no prices or refund schedule."),
            new("ownership", "Intellectual property", "Respect rights in DeepSprout’s material and other people’s work. Share content only when you have the right to share it. The platform may display your contributions to the audience selected by the feature."),
            new("conduct", "Prohibited conduct", "Do not harass people, impersonate others, share someone’s private information without permission, submit deceptive documents or attempt unauthorized access to accounts or systems."),
            new("suspension", "Account suspension and termination", "DeepSprout may restrict access to address misuse, fraud or safety and security risks. Where appropriate, affected users should receive the reason and a way to ask for review."),
            new("availability", "Service availability", "Features can change or become temporarily unavailable during maintenance or service disruptions. Confirm time-sensitive activity details with the organizer."),
            new("liability", "Limitation of liability", "Responsibilities and remedies are subject to applicable law. These terms preserve protections that the law gives you and that cannot be waived."),
            new("changes", "Changes to these terms", "Check the document version for updates. Material changes should be communicated through the service or to the email address associated with your account where appropriate."),
            new("disputes", "Governing law and disputes", "The governing jurisdiction and any formal dispute process are pending confirmation. Any mandatory rights or remedies under applicable law continue to apply."),
            new("contact", "Contact", "Use the contact details below for questions about these terms or to raise an account-related concern.")
        ]);

    public static LegalDocument Privacy { get; } = new(
        "Privacy Policy",
        "How DeepSprout uses your data and what you can control.",
        "This draft explains what you share with DeepSprout, what the service records as you use it and which information other people may see.",
        [
            new("approach", "Our approach to privacy", "Your personal journey belongs in your Individual workspace. Shared features use data for a specific purpose, such as confirming a booking or reviewing an assignment. The legal identity of the service operator is pending confirmation."),
            new("information", "Information we collect", "Depending on the features you use, DeepSprout handles account and verification details, Quick Setup answers, recovery and practice records, community contributions, event participation and institution applications. Technical information may include session and request records needed to run and protect the service."),
            new("collection", "How information is collected", "You provide information when you register, complete setup, post or apply for an activity. The service records actions such as a completed practice, a booking change or an organizer’s attendance update. Optional browser features use the permissions you grant."),
            new("use", "How we use your information", "Information supports account access, email verification, personalized plans, saved progress, community moderation, institution verification, bookings and service security."),
            new("legal-bases", "Legal basis for processing", "Acknowledging this notice is separate from any permission you grant for optional features. The applicable legal bases depend on the deployment and processing purpose and will be set out in the published policy."),
            new("personal-journey", "Recovery and practice data", "Quick Setup answers, Recovery Plans, personal practice progress and Offline Routine records belong to the Individual workspace. The former personal Lab assessments are retired. Personal scores are for your own journey."),
            new("digital-shield", "Digital Shield and browser data", "When enabled, Digital Shield stores selected website settings and supported browsing observations in the browser. The current standard setup keeps protection and observations on the device. Any separate sync feature requires its own disclosure and choice. You can change browser permissions or turn off the extension."),
            new("personalization", "Personalization and automated suggestions", "DeepSprout uses your goals, preferences and recorded activity to suggest a next step. Suggestions help you decide what to do next. You choose whether to activate or adjust your plan."),
            new("institutions", "Information shared with institutions", "Institutions and assigned staff may access participation information relevant to their roles. Authorized platform staff may access records needed for verification, support or moderation."),
            new("community", "Community and public information", "Posts, comments, display names and reactions can be visible to others where you choose to participate. Avoid including private details in shared content. Reports may be reviewed by moderators."),
            new("events", "Events and Outdoor Activities", "Registration, bookings, waiting-list status and attendance can be shared with the organizer or assigned staff for that activity. Check the organizer’s notice before giving them additional information."),
            new("storage", "Cookies and local storage", "Session and antiforgery cookies support sign-in and form protection. Browser storage can hold preferences and local feature data. Clearing browser data can remove settings and records stored only on that device."),
            new("providers", "Third-party services", "When enabled, Google and Facebook sign-in exchange sign-in information with the selected provider. Email delivery and hosting depend on the deployment. The published policy will identify the applicable providers and what they process."),
            new("security", "Data storage and security", "Account and workspace permissions restrict access to stored records. Institution verification documents use restricted storage and are reviewed by authorized platform staff."),
            new("retention", "Data retention", "Retention depends on the record type and why the record is needed. Specific periods for account, activity, moderation and verification records are pending confirmation."),
            new("transfers", "International data transfers", "Storage and processing locations depend on the deployment and its providers. Applicable locations and safeguards are pending confirmation."),
            new("young-users", "Children and young users", "Only provide information appropriate to the activity. Where permission is required for a young person to participate, follow the applicable guardian and organizer requirements."),
            new("rights", "Your privacy rights", "Depending on applicable law, you may be entitled to request access, correction or deletion, or withdraw consent for processing that relies on it. Use the official privacy channel when it is listed below."),
            new("deletion", "Account deletion", "Deleting local browser data does not delete your server account. The process for requesting account and server-data deletion, including any records that must be retained, is pending confirmation."),
            new("changes", "Changes to this policy", "Check the document version to see what was updated. Material changes should be communicated through the service or through another appropriate channel."),
            new("contact", "Contact and privacy requests", "Use the official channel below when available. Describe the request first and wait for instructions before sending identity documents or other sensitive material.")
        ]);
}
