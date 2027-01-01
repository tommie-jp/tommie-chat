package main

// Google の連携の認可コードを、頼んだブラウザーに結び付ける (PKCE、RFC 7636)。
//
//	画面 (public/js/google-oauth.js)  合言葉 (code_verifier) を作り、そのハッシュ (code_challenge) を付けて Google に認可を頼む
//	Google                            コードを返す。ハッシュを覚えている
//	画面 → linkGoogleByCode RPC       コードと合言葉を送る
//	サーバー → Google                 コード・合言葉・クライアントの秘密を送る。合言葉がハッシュと合わなければ、Google が断る
//
// コードは戻り先の URL に入るので、アクセスログや閲覧の履歴に残る。合言葉は戻り先の URL に出ないので、
// 他人の未使用のコードを手に入れても、自分のセッションで使って、その人のアカウントを受け取ることができない

// isPKCECodeVerifier は、s が PKCE の合言葉として使える形か (RFC 7636: 43〜128 文字の、英数字と - . _ ~)
func isPKCECodeVerifier(s string) bool {
	if len(s) < 43 || len(s) > 128 {
		return false
	}
	for _, c := range []byte(s) {
		isAllowed := c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '.' || c == '_' || c == '~'
		if !isAllowed {
			return false
		}
	}
	return true
}
