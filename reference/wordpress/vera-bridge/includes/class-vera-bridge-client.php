<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Client {

	const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8787';
	const OPTION_BACKEND_URL  = 'vera_bridge_backend_url';
	const BRIDGE_HEADER       = 'X-VERA-Bridge';
	const BRIDGE_HEADER_VALUE = 'wordpress-local';
	const TIMEOUT_SECONDS     = 5;

	private static $instance = null;

	public static function get_instance() {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	private function __construct() {}

	public static function get_backend_url() {
		$stored = get_option( self::OPTION_BACKEND_URL, '' );
		if ( $stored && self::is_valid_backend_url( $stored ) ) {
			return rtrim( $stored, '/' );
		}
		return self::DEFAULT_BACKEND_URL;
	}

	public static function set_backend_url( $url ) {
		if ( ! self::is_valid_backend_url( $url ) ) {
			return new WP_Error( 'invalid_backend_url', 'Backend URL must be http://127.0.0.1:<port> or http://localhost:<port>.' );
		}
		update_option( self::OPTION_BACKEND_URL, sanitize_text_field( $url ) );
		return true;
	}

	public static function is_valid_backend_url( $url ) {
		if ( ! is_string( $url ) || empty( $url ) ) {
			return false;
		}
		$url = trim( $url );
		if ( ! preg_match( '#^http://(127\.0\.0\.1|localhost)(:\d{2,5})?(/.*)?$#i', $url ) ) {
			return false;
		}
		$parsed = wp_parse_url( $url );
		if ( empty( $parsed['host'] ) ) {
			return false;
		}
		$host = strtolower( $parsed['host'] );
		if ( $host !== '127.0.0.1' && $host !== 'localhost' ) {
			return false;
		}
		if ( isset( $parsed['port'] ) ) {
			$port = (int) $parsed['port'];
			if ( $port < 1 || $port > 65535 ) {
				return false;
			}
		}
		return true;
	}

	private function build_request_args() {
		return [
			'timeout'    => self::TIMEOUT_SECONDS,
			'headers'    => [
				self::BRIDGE_HEADER => self::BRIDGE_HEADER_VALUE,
			],
			'sslverify'  => false,
		];
	}

	private function decode_json_response( $response ) {
		if ( is_wp_error( $response ) ) {
			return $response;
		}

		$code = wp_remote_retrieve_response_code( $response );
		$body = wp_remote_retrieve_body( $response );
		$data = json_decode( $body, true );

		if ( ! is_array( $data ) ) {
			return new WP_Error( 'backend_invalid_json', 'Backend returned non-JSON response' );
		}

		if ( 200 !== (int) $code ) {
			$error_message = ! empty( $data['error'] ) && is_string( $data['error'] )
				? $data['error']
				: 'Backend returned HTTP ' . (int) $code;
			return new WP_Error( 'backend_http_error', $error_message );
		}

		return $data;
	}

	public function get_bridge_health() {
		$url      = self::get_backend_url() . '/internal/wp/bridge-health';
		$response = wp_remote_get( $url, $this->build_request_args() );
		return $this->decode_json_response( $response );
	}

	public function get_user_status( $vera_user_id ) {
		if ( ! self::is_valid_vera_user_id( $vera_user_id ) ) {
			return new WP_Error( 'invalid_vera_user_id', 'Invalid VERA user ID format.' );
		}

		$url      = self::get_backend_url() . '/internal/wp/user-status?userId=' . rawurlencode( $vera_user_id );
		$response = wp_remote_get( $url, $this->build_request_args() );
		return $this->decode_json_response( $response );
	}

	public function get_dashboard_summary( $vera_user_id ) {
		if ( ! self::is_valid_vera_user_id( $vera_user_id ) ) {
			return new WP_Error( 'invalid_vera_user_id', 'Invalid VERA user ID format.' );
		}

		$url      = self::get_backend_url() . '/internal/wp/dashboard-summary?userId=' . rawurlencode( $vera_user_id );
		$response = wp_remote_get( $url, $this->build_request_args() );
		return $this->decode_json_response( $response );
	}

	public function create_trial_code( $vera_user_id, $email = '', $grant_days = 30 ) {
		if ( ! self::is_valid_vera_user_id( $vera_user_id ) ) {
			return new WP_Error( 'invalid_vera_user_id', 'Invalid VERA user ID format.' );
		}

		$grant_days = (int) $grant_days;
		if ( $grant_days < 1 || $grant_days > 60 ) {
			return new WP_Error( 'invalid_grant_days', 'Grant days must be between 1 and 60.' );
		}

		$created_by = is_user_logged_in()
			? 'wp:' . (string) get_current_user_id()
			: 'wp:admin';

		$args = $this->build_request_args();
		$args['headers']['Content-Type'] = 'application/json';
		$args['body']                    = wp_json_encode(
			[
				'userId'    => $vera_user_id,
				'email'     => sanitize_email( $email ),
				'grantDays' => $grant_days,
				'purpose'   => 'trial_access',
				'createdBy' => $created_by,
			]
		);

		$url      = self::get_backend_url() . '/internal/wp/trial-code/create';
		$response = wp_remote_post( $url, $args );
		return $this->decode_json_response( $response );
	}

	public function list_trial_codes( $vera_user_id ) {
		if ( ! self::is_valid_vera_user_id( $vera_user_id ) ) {
			return new WP_Error( 'invalid_vera_user_id', 'Invalid VERA user ID format.' );
		}

		$url      = self::get_backend_url() . '/internal/wp/trial-code/list?userId=' . rawurlencode( $vera_user_id );
		$response = wp_remote_get( $url, $this->build_request_args() );
		return $this->decode_json_response( $response );
	}

	public function revoke_trial_code( $vera_user_id, $code_id ) {
		if ( ! self::is_valid_vera_user_id( $vera_user_id ) ) {
			return new WP_Error( 'invalid_vera_user_id', 'Invalid VERA user ID format.' );
		}
		if ( ! is_string( $code_id ) || ! preg_match( '/^invite_[a-f0-9]{8}$/', $code_id ) ) {
			return new WP_Error( 'invalid_code_id', 'Invalid code ID format.' );
		}

		$args = $this->build_request_args();
		$args['headers']['Content-Type'] = 'application/json';
		$args['body']                    = wp_json_encode(
			[
				'userId' => $vera_user_id,
				'codeId' => sanitize_text_field( $code_id ),
			]
		);

		$url      = self::get_backend_url() . '/internal/wp/trial-code/revoke';
		$response = wp_remote_post( $url, $args );
		return $this->decode_json_response( $response );
	}

	public static function is_valid_vera_user_id( $id ) {
		if ( ! is_string( $id ) || empty( $id ) ) {
			return false;
		}
		return (bool) preg_match( '/^[A-Za-z0-9_-]{1,40}$/', $id );
	}

	public static function sanitize_error_message( $error ) {
		if ( is_wp_error( $error ) ) {
			$msg = $error->get_error_message();
		} elseif ( is_string( $error ) ) {
			$msg = $error;
		} else {
			$msg = 'Unknown error';
		}
		$msg = wp_strip_all_tags( $msg );
		if ( strlen( $msg ) > 120 ) {
			$msg = substr( $msg, 0, 120 ) . '…';
		}
		return $msg;
	}
}
