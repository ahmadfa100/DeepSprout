using DeepSprout.Domain.V5;

namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    private static readonly (string Author, string Topic, DateOnly Day, string Title, string Message, (string Author, string Text)[] Comments, string[] Likes)[] Posts =
    [
        ("sara", "wins", new(2026, 9, 12), "Second Nebras course complete",
            "Data Analytics with Python is done — my case study on Amman air quality was approved. What helped most this year: one focused hour every morning before I open my phone, and practising the evidence drills twice a week.",
            [("laith", "Congratulations! Your Friday NO2 finding was the best insight in the cohort."), ("maya", "Well deserved. See you in the next one?")],
            ["laith", "maya", "hamza", "dana", "noor"]),
        ("hamza", "tips", new(2026, 11, 22), "Phone in another room during project work",
            "Building the secure API took me three evenings. The single change that worked: phone in the kitchen, 50-minute blocks, then a 10-minute walk. I finished the tests a day early.",
            [("ahmad", "Trying this tonight for the dashboard project."), ("sara", "Same here — the walk between blocks makes a big difference.")],
            ["ahmad", "sara", "mohammad", "yazan"]),
        ("laith", "progress", new(2026, 12, 15), "RAG milestone approved",
            "My course-policy assistant passed the Milestone 3 review: recall@5 of 0.88 and it refuses questions the documents cannot answer. Next: improving Arabic retrieval.",
            [("jana", "The refusal behaviour is impressive. Which threshold did you use?"), ("laith", "0.35 cosine similarity on the re-ranked top result, tuned on 25 questions.")],
            ["jana", "maya", "zaid", "sara", "leen", "basel"]),
        ("abdullah", "wins", new(2026, 4, 25), "612 seedlings in Ajloun",
            "Our spring camp team planted 612 native oak and pistachio seedlings in two days with the reserve rangers. Proud of everyone on Team Cedar.",
            [("ruba", "Best weekend of the year!"), ("aya", "Can't wait to see the survival count in the summer.")],
            ["ruba", "aya", "hussein", "sara", "hamza", "laith"]),
        ("aya", "tips", new(2026, 12, 7), "A field notebook beats a phone for surveys",
            "During the transect practice I kept everything in a waterproof notebook and typed it up at home. No battery worries and no notifications pulling me away from the quadrats.",
            [("yara", "Good tip — my phone died halfway through quadrat 7."), ("salma", "Which notebook do you use?")],
            ["yara", "salma", "abdullah", "tala"]),
        ("ahmad", "questions", new(2026, 12, 14), "Keeping practice going during exam weeks?",
            "University exams start next week and the bootcamp continues. How do you keep your practice and routine going without burning out?",
            [("dana", "I drop to the minimum: one practice and the routine on most days. Missing a day is fine."), ("hamza", "Short blocks. Even 15 minutes keeps the habit alive.")],
            ["dana", "hamza", "rawan"]),
        ("ruba", "progress", new(2026, 12, 13), "Water sampling day",
            "Learned to measure dissolved oxygen properly today. The downstream drop near the picnic area was much bigger than I expected.",
            [("mustafa", "Same result for our team at C3.")],
            ["mustafa", "abdullah", "aya"]),
        ("jana", "tips", new(2026, 11, 29), "Notifications off while training models",
            "I keep Do Not Disturb on whenever a model is training. It turned waiting time into reading time — I finished two papers on retrieval evaluation this month.",
            [("leen", "Stealing this idea.")],
            ["leen", "laith", "faris"]),
    ];

    private async Task SeedCommunity()
    {
        var moderator = admin;
        foreach (var post in Posts)
        {
            var day = Day(post.Day.Year, post.Day.Month, post.Day.Day);
            var created = At(day, 20, random.Next(0, 50));
            if (created > now) created = now.AddHours(-5);
            var row = await Save(new Post
            {
                PublicId = Guid.NewGuid(), AuthorPersonId = P(post.Author).Id, TopicCode = post.Topic, Body = post.Title + "\n\n" + post.Message,
                Status = "Published", PublishedAtUtc = created.AddHours(2), CreatedAtUtc = created
            });
            Audit("community.Post", row.Id, P(post.Author).Id, "Member", "Submit", null, "Draft", created);
            Audit("community.Post", row.Id, moderator, "Admin", "Moderate", "Draft", "Published", created.AddHours(2));
            var offset = 3;
            foreach (var (author, text) in post.Comments)
            {
                var at = created.AddHours(offset += random.Next(2, 9));
                if (at > now) at = now.AddMinutes(-20);
                db.Add(new Comment { PostId = row.Id, AuthorPersonId = P(author).Id, Body = text, Status = "Published", CreatedAtUtc = at });
            }
            foreach (var liker in post.Likes)
            {
                var at = created.AddHours(random.Next(2, 30));
                db.Add(new PostInteraction { PostId = row.Id, PersonId = P(liker).Id, Kind = "Reaction", ReactionCode = "Like",
                    CreatedAtUtc = at > now ? now.AddMinutes(-10) : at });
            }
        }
        await db.SaveChangesAsync(ct);
    }
}
