<?php

class ParentClass {
    public function testMethod() {
        return 'parent';
    }
}

class ChildClass extends ParentClass {
    public function testMethod() {
        return 'child';
    }
}
