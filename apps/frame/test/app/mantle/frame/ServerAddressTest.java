package app.mantle.frame;

/**
 * Plain main-method tests for the server address rules. The frame has no test runner, so this runs on the
 * build machine: bash apps/frame/build.sh test (npm run test -w @fd/frame). Exits non-zero on any failure.
 */
public final class ServerAddressTest {
  private static int checks;
  private static int failed;

  public static void main(String[] args) {
    accepted();
    refused();
    selfHostedLocalAddresses();
    sameOrigin();
    mantleMarker();
    System.out.println(checks + " checks, " + failed + " failed");
    if (failed > 0) System.exit(1);
  }

  private static void accepted() {
    expectOrigin("https://family.example.com", false, "https://family.example.com");
    expectOrigin("https://family.example.com/", false, "https://family.example.com");
    expectOrigin("https://family.example.com/pair?code=123456#top", false, "https://family.example.com");
    expectOrigin("  https://family.example.com  ", false, "https://family.example.com");
    expectOrigin("family.example.com", false, "https://family.example.com");
    expectOrigin("family.example.com/some/page", false, "https://family.example.com");
    expectOrigin("HTTPS://Family.Example.COM", false, "https://family.example.com");
    expectOrigin("https://family.example.com:443", false, "https://family.example.com");
    expectOrigin("https://family.example.com:8443/", false, "https://family.example.com:8443");
    expectOrigin("https://[2001:db8::1]:8443", false, "https://[2001:db8::1]:8443");
    expectOrigin("https://localhost:5173", false, "https://localhost:5173");
  }

  private static void refused() {
    expectRefused(null, false);
    expectRefused("", false);
    expectRefused("   ", false);
    expectRefused("ftp://family.example.com", false);
    expectRefused("file:///sdcard/family.html", false);
    expectRefused("javascript:alert(1)", false);
    expectRefused("https://family example.com", false);
    expectRefused("https://user:secret@family.example.com", false);
    expectRefused("https://", false);
    expectRefused("https://family.example.com:0", false);
    expectRefused("https://family.example.com:99999", false);
    expectRefused("http://family.example.com", false);
    expectRefused("http://family.example.com", true);
    expectRefused("http://8.8.8.8:5173", true);
    expectRefused("http://192.169.0.1", true);
  }

  private static void selfHostedLocalAddresses() {
    expectOrigin("http://localhost:5173/", true, "http://localhost:5173");
    expectOrigin("http://10.0.2.2:5173", true, "http://10.0.2.2:5173");
    expectOrigin("http://192.168.1.20", true, "http://192.168.1.20");
    expectOrigin("http://192.168.1.20:80", true, "http://192.168.1.20");
    expectOrigin("http://10.4.5.6:8787/x", true, "http://10.4.5.6:8787");
    expectOrigin("http://172.16.0.1", true, "http://172.16.0.1");
    expectOrigin("http://172.31.255.1", true, "http://172.31.255.1");
    expectOrigin("http://127.0.0.1:8787", true, "http://127.0.0.1:8787");
    expectOrigin("http://printer.local:8080", true, "http://printer.local:8080");
    expectOrigin("http://[::1]:5173", true, "http://[::1]:5173");
    expectRefused("http://172.32.0.1", true);
    expectRefused("http://172.15.0.1", true);
    expectRefused("http://example.com", true);
  }

  private static void sameOrigin() {
    ServerAddress server = parse("https://family.example.com", false);
    check(server.contains("https://family.example.com/"), "same origin, root");
    check(server.contains("https://family.example.com/pair"), "same origin, pairing page");
    check(server.contains("https://FAMILY.example.com:443/x"), "same origin, case and default port");
    check(!server.contains("https://family.example.com:8443/"), "other port is refused");
    check(!server.contains("http://family.example.com/"), "other scheme is refused");
    check(!server.contains("https://family.example.com.evil.test/"), "longer host is refused");
    check(!server.contains("https://evil.test/family.example.com"), "host named in the path is refused");
    check(!server.contains("https://evil.test/?u=https://family.example.com"), "host named in the query is refused");
    check(!server.contains("https://family.example.com|x"), "unparseable URL is refused");
    check(!server.contains("about:blank"), "about:blank is refused");
    check(!server.contains("data:text/html,x"), "data: URL is refused");
    check(!server.contains(null), "null is refused");
    check(!server.contains(""), "empty is refused");

    ServerAddress lan = parse("http://192.168.1.20:5173", true);
    check(lan.contains("http://192.168.1.20:5173/pair"), "LAN origin, pairing page");
    check(!lan.contains("http://192.168.1.20:80/"), "LAN origin, other port is refused");
    check(!lan.contains("https://192.168.1.20:5173/"), "LAN origin, https is another origin");
  }

  private static void mantleMarker() {
    String mantle = "<html><head><link rel=\"stylesheet\" href=\"/auth.css\" /></head>"
        + "<body><main></main><script src=\"/auth.js\" defer></script></body></html>";
    check(ServerAddress.looksLikeMantle(mantle), "pairing page from mantle is accepted");
    check(!ServerAddress.looksLikeMantle("<html><script src=\"/auth.js\"></script></html>"),
        "auth.js alone is not enough");
    check(!ServerAddress.looksLikeMantle("<html><title>Some other site</title></html>"), "other site is refused");
    check(!ServerAddress.looksLikeMantle(null), "no body is refused");
  }

  private static ServerAddress parse(String input, boolean selfHosted) {
    try {
      return ServerAddress.parse(input, selfHosted);
    } catch (ServerAddress.Invalid e) {
      throw new AssertionError("could not parse " + input + ": " + e.getMessage(), e);
    }
  }

  private static void expectOrigin(String input, boolean selfHosted, String origin) {
    checks++;
    try {
      String got = ServerAddress.parse(input, selfHosted).origin();
      if (!origin.equals(got)) fail(input + " gave " + got + ", expected " + origin);
    } catch (ServerAddress.Invalid e) {
      fail(input + " was refused: " + e.getMessage());
    }
  }

  private static void expectRefused(String input, boolean selfHosted) {
    checks++;
    try {
      String got = ServerAddress.parse(input, selfHosted).origin();
      fail(input + " was accepted as " + got);
    } catch (ServerAddress.Invalid e) {
      // Expected: the refusal message is for the setup screen, and must not be empty.
      if (e.getMessage() == null || e.getMessage().isEmpty()) fail(input + " refused with no message");
    }
  }

  private static void check(boolean ok, String what) {
    checks++;
    if (!ok) fail(what);
  }

  private static void fail(String what) {
    failed++;
    System.out.println("FAIL " + what);
  }
}
