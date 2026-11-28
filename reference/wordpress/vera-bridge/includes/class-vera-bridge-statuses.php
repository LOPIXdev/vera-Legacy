<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Statuses {

	public static function application_label( $status ) {
		$labels = [
			'draft'             => 'Taslak',
			'submitted'         => 'Başvuru Alındı',
			'in_review'         => 'İnceleniyor',
			'profile_preparing' => 'Profil Hazırlanıyor',
			'code_ready'        => 'Kod Hazır',
			'rejected'          => 'Onaylanmadı',
			'archived'          => 'Arşivlendi',
		];

		return $labels[ sanitize_key( $status ) ] ?? self::fallback_label( $status );
	}

	public static function mapping_label( $status ) {
		$labels = [
			'pending'                    => 'Beklemede',
			'pending_backend_validation' => 'Backend Doğrulaması Bekliyor',
			'application_submitted'      => 'Başvuru Alındı',
			'profile_preparing'          => 'Profil Hazırlanıyor',
			'code_ready'                 => 'Kod Hazır',
			'linked'                     => 'Eşleşti',
			'frozen'                     => 'Donduruldu',
			'archived'                   => 'Arşivlendi',
		];

		return $labels[ sanitize_key( $status ) ] ?? self::fallback_label( $status );
	}

	public static function access_label( $status ) {
		$labels = [
			'unknown'          => 'Bilinmiyor',
			'no_access'        => 'Erişim Yok',
			'trial_active'     => 'Trial Aktif',
			'paid_active'      => 'Ücretli Aktif',
			'grace_period'     => 'Ek Süre',
			'expired_readonly' => 'Dondurulmuş',
			'suspended'        => 'Askıya Alındı',
		];

		return $labels[ sanitize_key( $status ) ] ?? self::fallback_label( $status );
	}

	public static function whatsapp_label( $status ) {
		$labels = [
			'unlinked' => 'Bağlı Değil',
			'pending'  => 'Bekliyor',
			'linked'   => 'Bağlı',
		];

		return $labels[ sanitize_key( $status ) ] ?? self::fallback_label( $status );
	}

	public static function trial_code_label( $status ) {
		$labels = [
			'active'   => 'Aktif',
			'used'     => 'Kullanıldı',
			'expired'  => 'Süresi Doldu',
			'revoked'  => 'İptal Edildi',
			'unknown'  => 'Bilinmiyor',
			'pending'  => 'Bekliyor',
		];

		return $labels[ sanitize_key( $status ) ] ?? self::fallback_label( $status );
	}

	public static function application_next_step( $status ) {
		$labels = [
			'submitted'         => 'İncelemeye al',
			'in_review'         => 'Profil hazırlamaya geç',
			'profile_preparing' => 'Mapping ve kod hazırlığını kontrol et',
			'code_ready'        => 'Kullanıcıya kod iletimi / WhatsApp aktivasyonu bekleniyor',
			'rejected'          => 'Pasif',
			'archived'          => 'Pasif',
			'draft'             => 'Gönderim bekleniyor',
		];

		return $labels[ sanitize_key( $status ) ] ?? 'Kontrol et';
	}

	public static function fallback_label( $value ) {
		$value = (string) $value;
		if ( '' === $value ) {
			return '—';
		}

		return ucwords( str_replace( '_', ' ', sanitize_text_field( $value ) ) );
	}
}
