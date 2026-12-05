package observability

import "testing"

func TestClientPlatformListaCerrada(t *testing.T) {
	cases := map[string]string{
		"web": "web", " Android ": "android", "IOS": "ios",
		"windows": "unknown", "": "unknown", "<script>": "unknown",
	}
	for in, want := range cases {
		if got := ClientPlatform(in); got != want {
			t.Errorf("ClientPlatform(%q) = %q, quiero %q", in, got, want)
		}
	}
}
