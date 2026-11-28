<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge {

	private static $instance = null;

	public static function get_instance() {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	private function __construct() {
		$this->init();
	}

	private function init() {
		if ( is_admin() ) {
			VERA_Bridge_Admin::get_instance();
			add_action( 'admin_init', [ 'VERA_Bridge_Pages', 'ensure_pages' ] );
		}
		VERA_Bridge_Shortcodes::get_instance();
	}
}
