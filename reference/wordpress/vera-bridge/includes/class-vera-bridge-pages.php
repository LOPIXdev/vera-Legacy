<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Pages {

	const PAGE_DEFS = [
		'panel'      => [
			'slug'    => 'vera-panel',
			'title'   => 'VERA Panel',
			'content' => '[vera_dashboard]',
		],
		'onboarding' => [
			'slug'    => 'vera-basvuru',
			'title'   => 'VERA Başvuru',
			'content' => '[vera_onboarding_form]',
		],
		'login'      => [
			'slug'    => 'vera-giris',
			'title'   => 'VERA Giriş',
			'content' => '[vera_login_box]',
		],
	];

	/**
	 * Ensure all VERA pages exist. Idempotent.
	 * Throttled via transient to avoid DB hits on every admin load.
	 * Re-runs automatically when plugin version changes.
	 */
	public static function ensure_pages() {
		if ( ! is_admin() ) {
			return;
		}

		$cache_key = 'vera_pages_ensured';
		$cached    = get_transient( $cache_key );
		if ( $cached === VERA_BRIDGE_VERSION ) {
			return;
		}

		foreach ( self::PAGE_DEFS as $key => $def ) {
			self::ensure_page( $key, $def );
		}

		set_transient( $cache_key, VERA_BRIDGE_VERSION, 10 * MINUTE_IN_SECONDS );
	}

	private static function ensure_page( $key, array $def ) {
		$existing = get_page_by_path( $def['slug'] );

		if ( ! $existing ) {
			$page_id = wp_insert_post( [
				'post_title'   => $def['title'],
				'post_name'    => $def['slug'],
				'post_status'  => 'publish',
				'post_type'    => 'page',
				'post_content' => $def['content'],
			] );

			if ( $page_id && ! is_wp_error( $page_id ) ) {
				update_post_meta( $page_id, '_vera_bridge_managed_page', '1' );
				update_post_meta( $page_id, '_vera_bridge_page_key', $key );
				VERA_Bridge_Audit::log( 'page_created', 'page', (string) $page_id, [
					'slug' => $def['slug'],
					'key'  => $key,
				] );
			}
			return;
		}

		$managed = get_post_meta( $existing->ID, '_vera_bridge_managed_page', true );

		if ( ! $managed ) {
			VERA_Bridge_Audit::log( 'page_conflict_detected', 'page', (string) $existing->ID, [
				'slug' => $def['slug'],
				'key'  => $key,
			] );
			return;
		}

		update_post_meta( $existing->ID, '_vera_bridge_page_key', $key );

		$current_content  = trim( $existing->post_content );
		$expected_content = trim( $def['content'] );

		if ( $current_content === $expected_content ) {
			if ( 'publish' !== $existing->post_status ) {
				wp_update_post( [
					'ID'          => $existing->ID,
					'post_status' => 'publish',
				] );
				VERA_Bridge_Audit::log( 'page_updated', 'page', (string) $existing->ID, [
					'slug'   => $def['slug'],
					'key'    => $key,
					'change' => 'republished',
				] );
			}
			return;
		}

		// Content differs — only update if currently empty (user cleared it)
		if ( empty( $current_content ) ) {
			wp_update_post( [
				'ID'           => $existing->ID,
				'post_content' => $def['content'],
				'post_status'  => 'publish',
			] );
			VERA_Bridge_Audit::log( 'page_updated', 'page', (string) $existing->ID, [
				'slug'   => $def['slug'],
				'key'    => $key,
				'change' => 'content_restored',
			] );
		}
		// If content differs and is not empty: user edited it, leave it alone.
	}

	/**
	 * Get status of all VERA pages. Used by admin UI.
	 */
	public static function get_page_statuses() {
		$result = [];
		foreach ( self::PAGE_DEFS as $key => $def ) {
			$existing = get_page_by_path( $def['slug'] );
			if ( ! $existing ) {
				$result[ $key ] = [
					'slug'     => $def['slug'],
					'title'    => $def['title'],
					'status'   => 'missing',
					'url'      => null,
					'id'       => null,
					'managed'  => false,
					'conflict' => false,
				];
			} else {
				$managed  = (bool) get_post_meta( $existing->ID, '_vera_bridge_managed_page', true );
				$conflict = ! $managed;
				$result[ $key ] = [
					'slug'     => $def['slug'],
					'title'    => $def['title'],
					'status'   => $conflict ? 'conflict' : ( 'publish' === $existing->post_status ? 'ok' : $existing->post_status ),
					'url'      => get_permalink( $existing->ID ),
					'id'       => $existing->ID,
					'managed'  => $managed,
					'conflict' => $conflict,
				];
			}
		}
		return $result;
	}

	/**
	 * Get published permalink for a VERA page by key ('panel', 'onboarding', 'login').
	 * Returns null if page does not exist or is not published.
	 */
	public static function get_page_url( $key ) {
		if ( ! isset( self::PAGE_DEFS[ $key ] ) ) {
			return null;
		}
		$existing = get_page_by_path( self::PAGE_DEFS[ $key ]['slug'] );
		if ( $existing && 'publish' === $existing->post_status ) {
			return get_permalink( $existing->ID );
		}
		return null;
	}
}
