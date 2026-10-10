package com.omnixglobalai.portal;

/** Where the client portal lives, and the pages a notification may open. */
final class Portal {

    static final String ORIGIN = "https://user.omnixglobalai.com";
    static final String API = ORIGIN + "/api/v1/portal";
    static final String REFRESH_URL = API + "/auth/refresh";

    private Portal() {}

    /** Only these portal pages can be opened from a notification. */
    static boolean isKnownPage(String path) {
        return "/".equals(path) || "/orders".equals(path) || "/licences".equals(path) || "/store".equals(path) || "/accounts".equals(path);
    }
}
