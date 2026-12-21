package app.mantle.frame;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/**
 * The address of a mantle server, reduced to its origin (scheme, host, port). Only java.net is used, so
 * the rules run on the build machine: test/app/mantle/frame/ServerAddressTest.java.
 *
 * https is always accepted. http is accepted only when the setup's "Self-hosted on my network" switch is on
 * and the host is this device or the local network. Any other scheme is refused.
 */
final class ServerAddress {
  /** A refused address. The message is shown on the setup screen as it is. */
  static final class Invalid extends Exception {
    private static final long serialVersionUID = 1L;

    Invalid(String message) {
      super(message);
    }
  }

  private final String scheme;
  private final String host;
  private final int port; // -1 when it is the scheme's default

  private ServerAddress(String scheme, String host, int port) {
    this.scheme = scheme;
    this.host = host;
    this.port = port;
  }

  /**
   * Reads what the user typed. A bare host means https. Anything after the origin (path, query, fragment)
   * is dropped, so the frame only ever loads the server's own pages.
   */
  static ServerAddress parse(String input, boolean selfHosted) throws Invalid {
    String text = input == null ? "" : input.trim();
    if (text.isEmpty()) throw new Invalid("Enter the address of your mantle server.");
    if (!text.contains("://")) text = "https://" + text;
    URI uri;
    try {
      uri = new URI(text);
    } catch (URISyntaxException e) {
      throw new Invalid("That doesn't look like a web address.");
    }
    String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
    if (!scheme.equals("https") && !scheme.equals("http")) throw new Invalid("Use an https:// address.");
    String host = uri.getHost();
    if (host == null) throw new Invalid("That doesn't look like a web address.");
    if (uri.getRawUserInfo() != null) throw new Invalid("Leave out the user name and password.");
    if (scheme.equals("http") && !(selfHosted && isOnOwnNetwork(host))) {
      throw new Invalid("Plain http:// is only for a server on your own network. Use https://, or turn on "
          + "\"Self-hosted on my network\" for a local address.");
    }
    int port = uri.getPort();
    if (port == 0 || port > 65535) throw new Invalid("That port number isn't valid.");
    if (port == defaultPort(scheme)) port = -1;
    return new ServerAddress(scheme, host.toLowerCase(Locale.ROOT), port);
  }

  /**
   * This device or a host on the local network: localhost, loopback, the private IPv4 ranges (10/8 covers the
   * emulator's 10.0.2.2), *.local names, and IPv6 loopback or unique local addresses.
   */
  static boolean isOnOwnNetwork(String host) {
    String h = host.toLowerCase(Locale.ROOT);
    if (h.equals("localhost") || h.endsWith(".local") || h.equals("[::1]")) return true;
    if (h.startsWith("[fc") || h.startsWith("[fd")) return true;
    String[] parts = h.split("\\.");
    if (parts.length != 4) return false;
    int[] octet = new int[4];
    for (int i = 0; i < 4; i++) {
      if (!parts[i].matches("[0-9]{1,3}")) return false;
      octet[i] = Integer.parseInt(parts[i]);
      if (octet[i] > 255) return false;
    }
    int a = octet[0];
    int b = octet[1];
    return a == 10 || a == 127 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168);
  }

  /** scheme://host[:port], the one form saved on the frame. */
  String origin() {
    return scheme + "://" + host + (port == -1 ? "" : ":" + port);
  }

  /** The dashboard. */
  String homeUrl() {
    return origin() + "/";
  }

  /** The pairing code page, which a server shows to a frame that has no session yet. */
  String pairUrl() {
    return origin() + "/pair";
  }

  /**
   * True for this server's origin or any page on it. Anything that doesn't parse is refused, so the WebView
   * and the kiosk bridge stay closed to a page they can't read.
   */
  boolean contains(String url) {
    if (url == null) return false;
    URI uri;
    try {
      uri = new URI(url);
    } catch (URISyntaxException e) {
      return false;
    }
    String s = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
    String h = uri.getHost();
    if (h == null || !s.equals(scheme) || !h.toLowerCase(Locale.ROOT).equals(host)) return false;
    int p = uri.getPort() == -1 ? defaultPort(s) : uri.getPort();
    return p == (port == -1 ? defaultPort(scheme) : port);
  }

  /**
   * The probe's test for a mantle server: the pairing page links /auth.css and /auth.js (packages/core/worker/src/auth/
   * pages.tsx, the shared page layout). Any other site answering /pair fails it.
   */
  static boolean looksLikeMantle(String html) {
    return html != null && html.contains("href=\"/auth.css\"") && html.contains("src=\"/auth.js\"");
  }

  private static int defaultPort(String scheme) {
    return scheme.equals("https") ? 443 : 80;
  }

  @Override
  public String toString() {
    return origin();
  }
}
