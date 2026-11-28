<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Security {

	private static $vera_capabilities = [
		'vera_manage_system',
		'vera_manage_users',
		'vera_manage_access',
		'vera_view_all_users',
		'vera_view_assigned_users',
		'vera_view_own_dashboard',
		'vera_view_audit_logs',
		'vera_submit_onboarding',
		'vera_view_admin_panel',
	];

	public static function current_user_can_vera( $capability ) {
		if ( ! function_exists( 'current_user_can' ) ) {
			return false;
		}
		if ( ! in_array( $capability, self::$vera_capabilities, true ) ) {
			return false;
		}
		return (bool) current_user_can( $capability );
	}

	public static function safe_json_encode( $data, $flags = 0 ) {
		if ( ! is_array( $data ) && ! is_object( $data ) ) {
			return null;
		}
		$encoded = wp_json_encode( $data, $flags );
		return $encoded !== false ? $encoded : null;
	}

	/**
	 * Masks most of a string, leaving only the last few characters visible.
	 * Used for safe display of identifiers — never for storage of secrets.
	 */
	public static function mask_string( $value, $visible_chars = 4, $mask_char = '*' ) {
		if ( empty( $value ) || ! is_string( $value ) ) {
			return '';
		}
		$len = mb_strlen( $value );
		if ( $len <= $visible_chars ) {
			return str_repeat( $mask_char, $len );
		}
		return str_repeat( $mask_char, $len - $visible_chars ) . mb_substr( $value, - $visible_chars );
	}

	public static function esc_table_cell( $value ) {
		return esc_html( (string) $value );
	}
}
